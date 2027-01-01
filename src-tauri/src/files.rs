//! Read-only access to one file of the open repo, and opening it in the editor.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use crate::error::AppError;
use crate::ops::run_blocking_as;

pub(crate) const MAX_BYTES: u64 = 1_000_000;

pub(crate) fn not_inside_repo(rel: &str) -> AppError {
    AppError::Invalid(format!("Path must be relative and inside the repo: {rel}"))
}

/// `rel` as a plain relative path: no `..`, no root, no drive prefix. Does not touch the disk.
pub(crate) fn plain_relative_path(rel: &str) -> Result<&Path, AppError> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute()
        || !rel_path
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err(not_inside_repo(rel));
    }
    Ok(rel_path)
}

/// Canonical path of `rel`, which must lead to a file inside the canonical `repo`.
pub(crate) fn repo_file_path(repo: &Path, rel: &str) -> Result<PathBuf, AppError> {
    let rel_path = plain_relative_path(rel)?;
    let root = repo
        .canonicalize()
        .map_err(|e| AppError::Io("Cannot open the repo folder".into(), e))?;
    let full = root
        .join(rel_path)
        .canonicalize()
        .map_err(|e| AppError::Io(format!("Cannot open {rel}"), e))?;
    // A symlink inside the repo must not lead out of it.
    if !full.starts_with(&root) {
        return Err(not_inside_repo(rel));
    }
    // A FIFO or device would block the reader or never end.
    let is_file = fs::metadata(&full)
        .map_err(|e| AppError::Io(format!("Cannot open {rel}"), e))?
        .is_file();
    if !is_file {
        return Err(AppError::Invalid(format!("{rel} is not a regular file")));
    }
    Ok(full)
}

pub(crate) fn read_repo_file(repo: &Path, rel: &str) -> Result<String, AppError> {
    let full = repo_file_path(repo, rel)?;
    let file = File::open(&full).map_err(|e| AppError::Io(format!("Cannot open {rel}"), e))?;
    let mut bytes = Vec::new();
    // The limit is on the bytes read, so a file that grows after a size check cannot pass it.
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| AppError::Io(format!("Cannot read {rel}"), e))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(AppError::Invalid(format!("{rel} is too large")));
    }
    String::from_utf8(bytes)
        .map_err(|_| AppError::Invalid(format!("{rel} is not a UTF-8 text file")))
}

#[tauri::command]
pub async fn read_file(repo_path: String, path: String) -> Result<String, AppError> {
    run_blocking_as("Reading did not finish", move || {
        read_repo_file(Path::new(&repo_path), &path)
    })
    .await
}

/// VS Code with `file` as its one argument and no shell. On Windows the `code` launcher is the
/// batch file `code.cmd`: Rust std escapes its arguments for cmd.exe or refuses to start it.
fn editor_command(file: &Path) -> Command {
    let mut command = Command::new(if cfg!(windows) { "code.cmd" } else { "code" });
    command.arg(file);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // no console window
    command
}

/// Opens a file of the repo in VS Code; an error when VS Code is missing or fails.
#[tauri::command]
pub async fn open_in_editor(repo_path: String, path: String) -> Result<(), AppError> {
    run_blocking_as("Opening did not finish", move || {
        let file = repo_file_path(Path::new(&repo_path), &path)?;
        let status = editor_command(&file)
            .status()
            .map_err(|e| AppError::Io(format!("Cannot start VS Code for {path}"), e))?;
        if status.success() {
            Ok(())
        } else {
            Err(AppError::Invalid(format!(
                "VS Code did not open {path}: {status}"
            )))
        }
    })
    .await
}

/// `false` when the OS refuses to create the link (Windows without the privilege): the test skips.
#[cfg(test)]
pub(crate) fn link_file(target: &Path, link: &Path) -> bool {
    #[cfg(unix)]
    let created = std::os::unix::fs::symlink(target, link);
    #[cfg(windows)]
    let created = std::os::windows::fs::symlink_file(target, link);
    created.is_ok()
}

/// `link_file` for a folder: Windows has two kinds of link.
#[cfg(test)]
pub(crate) fn link_dir(target: &Path, link: &Path) -> bool {
    #[cfg(unix)]
    let created = std::os::unix::fs::symlink(target, link);
    #[cfg(windows)]
    let created = std::os::windows::fs::symlink_dir(target, link);
    created.is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_file_inside_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("src/a.ts"), "let a = 1;").unwrap();
        assert_eq!(
            read_repo_file(dir.path(), "src/a.ts").unwrap(),
            "let a = 1;"
        );
    }

    #[test]
    fn rejects_parent_and_absolute_paths() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        fs::write(outside.path(), "secret").unwrap();
        assert!(read_repo_file(dir.path(), "../x").is_err());
        assert!(read_repo_file(dir.path(), "a/../../x").is_err());
        assert!(read_repo_file(dir.path(), outside.path().to_str().unwrap()).is_err());
    }

    #[test]
    fn too_large_and_binary_files_are_errors() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("big.txt"), vec![b'a'; 1_000_001]).unwrap();
        fs::write(dir.path().join("bin.dat"), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(
            read_repo_file(dir.path(), "big.txt")
                .unwrap_err()
                .to_string(),
            "big.txt is too large"
        );
        assert!(
            read_repo_file(dir.path(), "bin.dat")
                .unwrap_err()
                .to_string()
                .contains("UTF-8")
        );
    }

    #[test]
    fn missing_file_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_repo_file(dir.path(), "nope.ts").is_err());
    }

    #[test]
    fn directory_is_not_a_regular_file() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        assert_eq!(
            read_repo_file(dir.path(), "src").unwrap_err().to_string(),
            "src is not a regular file"
        );
        assert_eq!(
            repo_file_path(dir.path(), "src").unwrap_err().to_string(),
            "src is not a regular file"
        );
    }

    #[test]
    fn editor_path_is_the_canonical_file_inside_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("src/a&calc&.py"), "").unwrap();
        assert_eq!(
            repo_file_path(dir.path(), "src/a&calc&.py").unwrap(),
            dir.path()
                .canonicalize()
                .unwrap()
                .join("src")
                .join("a&calc&.py")
        );
        assert!(repo_file_path(dir.path(), "../x").is_err());
        assert!(repo_file_path(dir.path(), outside.path().to_str().unwrap()).is_err());
        assert!(repo_file_path(dir.path(), "nope.py").is_err());
    }

    #[test]
    fn link_out_of_the_repo_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        if !link_file(outside.path(), &dir.path().join("link.py")) {
            return;
        }
        assert!(repo_file_path(dir.path(), "link.py").is_err());
        assert!(read_repo_file(dir.path(), "link.py").is_err());
    }

    #[test]
    fn editor_gets_the_path_as_its_only_argument() {
        let file = Path::new("/repo/src/a&calc&.py");
        let command = editor_command(file);
        let program = if cfg!(windows) { "code.cmd" } else { "code" };
        assert_eq!(command.get_program(), program);
        assert_eq!(command.get_args().collect::<Vec<_>>(), [file.as_os_str()]);
    }
}
