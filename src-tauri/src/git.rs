//! Git access: the hardened `git` runner, the state of the worktree, the diff of one file, the
//! branch list and `git switch`, the one command that writes to the repo.
//! The repo may be untrusted: its config, hooks and attributes must not run commands.

use std::collections::HashMap;
use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::files::{MAX_BYTES, not_inside_repo, plain_relative_path};
use crate::ops::run_blocking;

/// The most files `git_state` lists; `Changes::total` counts all.
const MAX_CHANGED_FILES: usize = 1000;

/// Points the hooks folder to the null device, so no hook of the repo runs.
const NO_HOOKS: &str = if cfg!(windows) {
    "core.hooksPath=NUL"
} else {
    "core.hooksPath=/dev/null"
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeStatus {
    Modified,
    Added,
    Deleted,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    /// Relative to the opened folder, forward slashes.
    pub path: String,
    pub status: ChangeStatus,
    /// Lines added and deleted; none for an untracked or binary file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    /// Can exceed `files.len()`: at most `MAX_CHANGED_FILES` files are listed.
    pub total: usize,
    pub files: Vec<ChangedFile>,
}

/// The checked-out branch and the last commit of a repo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoHead {
    /// `None` on a detached HEAD.
    pub branch: Option<String>,
    /// `None` before the first commit.
    pub commit: Option<String>,
    /// Commit time of `commit` in Unix seconds.
    pub committed_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitState {
    #[serde(flatten)]
    pub head: RepoHead,
    /// `None` when the repo defines its own filter driver: a status could run its command.
    pub changes: Option<Changes>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branches {
    /// Newest commit first.
    pub local: Vec<String>,
    /// `origin/name`, newest commit first; none that has a local branch.
    pub remote: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BranchKind {
    Local,
    Remote,
}

/// Runs `git` in `dir`; the stderr text, or the start error, when git is missing or the command
/// fails.
/// The repo may be untrusted: its config must not run commands (`core.fsmonitor`), no hook may
/// run, a bare repo in it must not be used, the index must not be rewritten and a missing object
/// must not start a fetch.
pub(crate) fn git_or_error(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    command
        .current_dir(dir)
        .env("GIT_NO_LAZY_FETCH", "1")
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "safe.bareRepository=explicit",
            "-c",
            NO_HOOKS,
        ])
        .args(args);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // no console window
    let output = command
        .output()
        .map_err(|e| format!("Cannot start git: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

/// Runs `git` in `dir`; `None` when git is missing or the command fails.
pub(crate) fn git(dir: &Path, args: &[&str]) -> Option<String> {
    git_or_error(dir, args).ok()
}

/// The HEAD of the git repo that contains `dir`; `None` outside a git repo or without git.
fn head(dir: &Path) -> Option<RepoHead> {
    // Empty on a detached HEAD. The command fails outside a repo, and also in git before 2.22.
    let output = match git(dir, &["branch", "--show-current"]) {
        Some(output) => output,
        None => {
            git(dir, &["rev-parse", "--show-prefix"])?;
            String::new()
        }
    };
    let branch = output.trim();
    let (commit, committed_at) = last_commit(dir).unzip();
    Some(RepoHead {
        branch: (!branch.is_empty()).then(|| branch.to_string()),
        commit,
        committed_at: committed_at.flatten(),
    })
}

/// Hash and commit time (Unix seconds) of HEAD; `None` before the first commit. A malformed commit
/// can have no time.
/// Not `git log`: `log.showSignature` in the config of the repo can run its `gpg.program`.
fn last_commit(dir: &Path) -> Option<(String, Option<i64>)> {
    // The closing `--`: a file named HEAD makes the revision ambiguous.
    let output = git(
        dir,
        &["rev-list", "--max-count=1", "--format=%ct", "HEAD", "--"],
    )?;
    // `commit <sha>`, then the formatted line.
    let mut lines = output.lines();
    let commit = lines.next()?.trim().strip_prefix("commit ")?;
    let time = lines.next().and_then(|line| line.trim().parse().ok());
    Some((commit.to_string(), time))
}

/// The HEAD commit of the git repo that contains `dir`; `None` without git or before the first commit.
pub(crate) fn head_commit(dir: &Path) -> Option<String> {
    let output = git(dir, &["rev-parse", "--verify", "-q", "HEAD"])?;
    let commit = output.trim();
    (!commit.is_empty()).then(|| commit.to_string())
}

/// The root commits of the git repo that contains `dir`, sorted and joined; the same history gives
/// the same text in any folder. `None` without git history.
pub(crate) fn repo_identity(dir: &Path) -> Option<String> {
    let output = git(dir, &["rev-list", "--max-parents=0", "HEAD"])?;
    let mut roots: Vec<&str> = output.lines().map(str::trim).collect();
    roots.retain(|root| !root.is_empty());
    roots.sort_unstable();
    (!roots.is_empty()).then(|| roots.join(","))
}

/// Whether the config of the repo itself (local and worktree scope, includes followed) has a key
/// for which `is_risky` holds; true when git cannot tell. A user or system key (git-lfs) counts
/// as trusted.
fn repo_config_has(repo: &Path, is_risky: impl Fn(&str) -> bool) -> bool {
    let Some(names) = git(
        repo,
        &[
            "config",
            "--list",
            "--includes",
            "--show-scope",
            "--name-only",
        ],
    ) else {
        return true;
    };
    names
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .any(|(scope, name)| matches!(scope, "local" | "worktree") && is_risky(name))
}

/// Whether the config of the repo itself defines a filter driver; true when git cannot tell. A
/// content compare runs the filter command of the repo, so it must not run then.
pub(crate) fn defines_repo_filter(repo: &Path) -> bool {
    repo_config_has(repo, |name| {
        name.starts_with("filter.")
            && [".clean", ".smudge", ".process"]
                .iter()
                .any(|key| name.ends_with(key))
    })
}

/// Whether the config of the repo itself moves the worktree, possibly out of the repo; true when
/// git cannot tell.
fn sets_worktree(repo: &Path) -> bool {
    repo_config_has(repo, |name| name == "core.worktree")
}

/// `None` when `dir` is not in a git repo or git is missing.
fn state(dir: &Path) -> Result<Option<GitState>, AppError> {
    // The path of `dir` below the git root, with a closing slash; empty at the root.
    let Some(prefix) = git(dir, &["rev-parse", "--show-prefix"]) else {
        return Ok(None);
    };
    let changes = if defines_repo_filter(dir) {
        None
    } else {
        Some(changes(dir, prefix.trim_end())?)
    };
    Ok(head(dir).map(|head| GitState { head, changes }))
}

fn changes(dir: &Path, prefix: &str) -> Result<Changes, AppError> {
    let status = git_or_error(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--no-renames",
            "--ignore-submodules=dirty",
            "--",
            ".",
        ],
    )
    .map_err(AppError::Invalid)?;
    // Fails before the first commit: HEAD is missing, so no file has line counts.
    let numstat = git(
        dir,
        &[
            "diff",
            "--numstat",
            "-z",
            "--relative",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=dirty",
            "HEAD",
            "--",
            ".",
        ],
    )
    .unwrap_or_default();
    let counts: HashMap<&str, (u64, u64)> = numstat.split('\0').filter_map(line_counts).collect();
    let mut all = status
        .split('\0')
        .filter_map(|entry| changed_file(entry, prefix, &counts));
    let files: Vec<ChangedFile> = all.by_ref().take(MAX_CHANGED_FILES).collect();
    let total = files.len() + all.count();
    Ok(Changes { total, files })
}

/// A path and its counts from one `--numstat -z` entry `added<TAB>deleted<TAB>path`; `None` for a
/// binary file (`-` counts) and for the empty text after the last separator.
fn line_counts(entry: &str) -> Option<(&str, (u64, u64))> {
    let mut parts = entry.splitn(3, '\t');
    let added = parts.next()?.parse().ok()?;
    let deleted = parts.next()?.parse().ok()?;
    Some((parts.next()?, (added, deleted)))
}

/// One `status --porcelain=v1 -z` entry `XY path`, with the path relative to the opened folder.
fn changed_file(
    entry: &str,
    prefix: &str,
    counts: &HashMap<&str, (u64, u64)>,
) -> Option<ChangedFile> {
    let (code, path) = entry.split_at_checked(3)?;
    let [x, y, _] = code.as_bytes() else {
        return None;
    };
    let path = path.strip_prefix(prefix)?;
    let (added, deleted) = counts.get(path).map_or((None, None), |&(added, deleted)| {
        (Some(added), Some(deleted))
    });
    Some(ChangedFile {
        path: path.to_string(),
        status: change_status(*x, *y),
        added,
        deleted,
    })
}

/// The status of the file against HEAD from the index code `x` and the worktree code `y`.
fn change_status(x: u8, y: u8) -> ChangeStatus {
    match (x, y) {
        (b'?', b'?') => ChangeStatus::Untracked,
        (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => ChangeStatus::Conflicted,
        (b'D', _) | (_, b'D') => ChangeStatus::Deleted,
        (b'A', _) | (_, b'A') => ChangeStatus::Added,
        _ => ChangeStatus::Modified,
    }
}

/// The diff of `rel` against HEAD. The file may be deleted, so only the text of the path and its
/// folder are checked.
fn diff(dir: &Path, rel: &str) -> Result<String, AppError> {
    let rel_path = plain_relative_path(rel)?;
    let root = dir
        .canonicalize()
        .map_err(|e| AppError::Io("Cannot open the repo folder".into(), e))?;
    // The folder can be gone too: the nearest folder that exists must lie inside the repo.
    let inside = root
        .join(rel_path)
        .ancestors()
        .skip(1)
        .find_map(|ancestor| ancestor.canonicalize().ok())
        .is_some_and(|folder| folder.starts_with(&root));
    if !inside {
        return Err(not_inside_repo(rel));
    }
    if defines_repo_filter(dir) {
        return Err(AppError::Invalid(
            "This repo defines a filter driver in its own git config, so the app does not run a diff".into(),
        ));
    }
    let text = git_or_error(
        dir,
        &[
            "--literal-pathspecs",
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--relative",
            "--ignore-submodules=dirty",
            "HEAD",
            "--",
            rel,
        ],
    )
    .map_err(AppError::Invalid)?;
    if text.len() as u64 > MAX_BYTES {
        return Err(AppError::Invalid(format!("The diff of {rel} is too large")));
    }
    Ok(text)
}

fn branches(dir: &Path) -> Result<Branches, AppError> {
    let refs = git_or_error(
        dir,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ],
    )
    .map_err(AppError::Invalid)?;
    let mut local = Vec::new();
    let mut remote = Vec::new();
    for name in refs.lines() {
        if let Some(branch) = name.strip_prefix("refs/heads/") {
            local.push(branch.to_string());
        } else if let Some(branch) = name.strip_prefix("refs/remotes/")
            && !branch.ends_with("/HEAD")
        {
            remote.push(branch.to_string());
        }
    }
    remote.retain(|branch| {
        branch
            .split_once('/')
            .is_none_or(|(_, name)| !local.iter().any(|existing| existing == name))
    });
    Ok(Branches { local, remote })
}

/// `git switch` to the branch `name`; a remote branch (`origin/name`) gets a local tracking branch.
/// Never forces: git keeps changes it can carry and refuses on a conflict, and an ignored file
/// is never overwritten. The error text is the stderr of git.
fn switch(dir: &Path, kind: BranchKind, name: &str) -> Result<(), AppError> {
    if name.starts_with('-') {
        return Err(AppError::Invalid(format!("Not a branch name: {name}")));
    }
    if defines_repo_filter(dir) {
        return Err(AppError::Invalid(
            "This repo defines a filter driver in its own git config, so the app does not switch branches".into(),
        ));
    }
    if sets_worktree(dir) {
        return Err(AppError::Invalid(
            "This repo sets core.worktree in its own git config, so the app does not switch branches".into(),
        ));
    }
    let full = match kind {
        BranchKind::Local => format!("refs/heads/{name}"),
        BranchKind::Remote => format!("refs/remotes/{name}"),
    };
    if git(dir, &["show-ref", "--verify", "-q", &full]).is_none() {
        return Err(AppError::Invalid(format!("Branch not found: {name}")));
    }
    let mut args = vec![
        "switch",
        "--no-guess",
        "--no-overwrite-ignore",
        "--no-recurse-submodules",
    ];
    if kind == BranchKind::Remote {
        args.push("--track");
    }
    args.push(name);
    git_or_error(dir, &args)
        .map(|_| ())
        .map_err(AppError::Invalid)
}

/// `None` when the folder is not in a git repo or git is missing.
#[tauri::command]
pub async fn git_state(repo_path: String) -> Result<Option<GitState>, AppError> {
    run_blocking(move || state(Path::new(&repo_path))).await
}

/// `None` when the folder is not in a git repo or git is missing.
#[tauri::command]
pub async fn repo_head(repo_path: String) -> Result<Option<RepoHead>, AppError> {
    run_blocking(move || Ok(head(Path::new(&repo_path)))).await
}

#[tauri::command]
pub async fn file_diff(repo_path: String, path: String) -> Result<String, AppError> {
    run_blocking(move || diff(Path::new(&repo_path), &path)).await
}

#[tauri::command]
pub async fn list_branches(repo_path: String) -> Result<Branches, AppError> {
    run_blocking(move || branches(Path::new(&repo_path))).await
}

#[tauri::command]
pub async fn switch_branch(
    repo_path: String,
    kind: BranchKind,
    name: String,
) -> Result<(), AppError> {
    run_blocking(move || switch(Path::new(&repo_path), kind, &name)).await
}

#[cfg(test)]
pub(crate) fn git_ok(dir: &Path, args: &[&str]) -> bool {
    git(dir, args).is_some()
}

/// Makes `d` a git repo with one commit of `a.ts`; `false` when git is not installed.
#[cfg(test)]
pub(crate) fn committed_repo(d: &Path) -> bool {
    if !git_ok(d, &["init", "-q"]) {
        return false;
    }
    std::fs::write(d.join("a.ts"), "1").unwrap();
    commit_all(d, "x");
    true
}

/// `git_ok` with a commit identity: the test machine may have none.
#[cfg(test)]
pub(crate) fn git_as_tester(d: &Path, args: &[&str]) -> bool {
    let identity: &[&str] = &["-c", "user.name=t", "-c", "user.email=t@t"];
    git_ok(d, &[identity, args].concat())
}

#[cfg(test)]
pub(crate) fn commit_all(d: &Path, message: &str) {
    assert!(git_ok(d, &["add", "-A"]));
    assert!(git_as_tester(d, &["commit", "-q", "-m", message]));
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{Duration, SystemTime};

    use super::*;

    fn changes_of(d: &Path) -> Changes {
        state(d).unwrap().unwrap().changes.unwrap()
    }

    fn file<'a>(changes: &'a Changes, path: &str) -> &'a ChangedFile {
        changes.files.iter().find(|f| f.path == path).unwrap()
    }

    fn changed(path: &str, status: ChangeStatus, counts: Option<(u64, u64)>) -> ChangedFile {
        ChangedFile {
            path: path.into(),
            status,
            added: counts.map(|c| c.0),
            deleted: counts.map(|c| c.1),
        }
    }

    fn current_branch(d: &Path) -> Option<String> {
        head(d)?.branch
    }

    fn unix_now() -> i64 {
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap();
        i64::try_from(now.as_secs()).unwrap()
    }

    #[test]
    fn head_has_the_branch_commit_and_time_also_in_a_subfolder() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let before = unix_now();
        if !committed_repo(d) {
            return;
        }
        let after = unix_now();
        assert!(git_ok(d, &["checkout", "-q", "-b", "feature"]));
        let sub = d.join("sub");
        fs::create_dir(&sub).unwrap();

        let root_head = head(d).unwrap();

        assert_eq!(root_head.branch.as_deref(), Some("feature"));
        assert!(root_head.commit.is_some());
        assert_eq!(root_head.commit, head_commit(d));
        let committed_at = root_head.committed_at.unwrap();
        assert!((before..=after).contains(&committed_at), "{committed_at}");
        assert_eq!(head(&sub), Some(root_head));
    }

    #[test]
    fn head_on_a_detached_head_has_no_branch() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        assert!(git_ok(d, &["checkout", "-q", "--detach"]));

        let head = head(d).unwrap();

        assert_eq!(head.branch, None);
        assert!(head.commit.is_some());
        assert!(head.committed_at.is_some());
    }

    #[test]
    fn head_before_the_first_commit_has_only_a_branch() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !git_ok(d, &["init", "-q"]) {
            return;
        }

        let head = head(d).unwrap();

        assert!(head.branch.is_some());
        assert_eq!(head.commit, None);
        assert_eq!(head.committed_at, None);
    }

    #[test]
    fn head_is_none_outside_a_git_repo() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(head(dir.path()), None);
    }

    #[test]
    fn head_has_the_commit_when_a_file_is_named_head() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        fs::write(d.join("HEAD"), "x").unwrap();

        let head = head(d).unwrap();

        assert!(head.commit.is_some());
        assert!(head.committed_at.is_some());
    }

    #[test]
    fn head_serializes_in_camel_case_with_nulls() {
        let known = RepoHead {
            branch: Some("main".into()),
            commit: Some("abc".into()),
            committed_at: Some(5),
        };
        let unknown = RepoHead {
            branch: None,
            commit: None,
            committed_at: None,
        };
        assert_eq!(
            serde_json::to_string(&known).unwrap(),
            r#"{"branch":"main","commit":"abc","committedAt":5}"#
        );
        assert_eq!(
            serde_json::to_string(&unknown).unwrap(),
            r#"{"branch":null,"commit":null,"committedAt":null}"#
        );
    }

    #[test]
    fn repo_identity_is_the_same_in_a_copy_and_none_without_history() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original");
        fs::create_dir(&original).unwrap();
        if !committed_repo(&original) {
            return;
        }
        let copy = dir.path().join("copy");
        assert!(git_ok(
            dir.path(),
            &["clone", "-q", "original", copy.to_str().unwrap()]
        ));
        let identity = repo_identity(&original).unwrap();
        assert_eq!(repo_identity(&copy), Some(identity));
        let plain = dir.path().join("plain");
        fs::create_dir(&plain).unwrap();
        assert_eq!(repo_identity(&plain), None);
    }

    #[test]
    fn head_commit_is_none_before_the_first_commit() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !git_ok(d, &["init", "-q"]) {
            return;
        }
        assert_eq!(head_commit(d), None);
        fs::write(d.join("a.ts"), "1").unwrap();
        commit_all(d, "x");
        assert_eq!(head_commit(d).map(|c| c.len()), Some(40));
    }

    #[test]
    fn state_is_none_outside_a_git_repo() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(state(dir.path()).unwrap(), None);
    }

    #[test]
    fn state_lists_every_status_with_line_counts() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        fs::write(d.join("gone.ts"), "gone").unwrap();
        fs::write(d.join("m.ts"), "1\n").unwrap();
        fs::write(d.join("bin.dat"), [0, 1, 2]).unwrap();
        commit_all(d, "more");
        fs::write(d.join("m.ts"), "1\n2\n3\n").unwrap();
        fs::write(d.join("bin.dat"), [0, 3, 4]).unwrap();
        fs::remove_file(d.join("gone.ts")).unwrap();
        fs::write(d.join("staged.ts"), "s\n").unwrap();
        assert!(git_ok(d, &["add", "staged.ts"]));
        fs::write(d.join("new.ts"), "n\n").unwrap();

        let state = state(d).unwrap().unwrap();

        assert!(state.head.branch.is_some());
        assert_eq!(state.head.commit, head_commit(d));
        let changes = state.changes.unwrap();
        assert_eq!(changes.total, 5);
        assert_eq!(
            changes.files,
            vec![
                changed("bin.dat", ChangeStatus::Modified, None),
                changed("gone.ts", ChangeStatus::Deleted, Some((0, 1))),
                changed("m.ts", ChangeStatus::Modified, Some((2, 0))),
                changed("staged.ts", ChangeStatus::Added, Some((1, 0))),
                changed("new.ts", ChangeStatus::Untracked, None),
            ]
        );
    }

    #[test]
    fn state_marks_a_merge_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        let base = current_branch(d).unwrap();
        assert!(git_ok(d, &["checkout", "-q", "-b", "other"]));
        fs::write(d.join("a.ts"), "other").unwrap();
        commit_all(d, "other");
        assert!(git_ok(d, &["checkout", "-q", &base]));
        fs::write(d.join("a.ts"), "base").unwrap();
        commit_all(d, "base");
        assert!(!git_as_tester(d, &["merge", "-q", "other"]));

        let changes = changes_of(d);

        assert_eq!(file(&changes, "a.ts").status, ChangeStatus::Conflicted);
    }

    #[test]
    fn state_keeps_a_non_ascii_path_unquoted() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        fs::write(d.join("módulo.ts"), "1\n").unwrap();
        commit_all(d, "more");
        fs::write(d.join("módulo.ts"), "1\n2\n").unwrap();
        fs::write(d.join("nuevo ñ.ts"), "n").unwrap();

        let changes = changes_of(d);

        assert_eq!(
            changes.files,
            vec![
                changed("módulo.ts", ChangeStatus::Modified, Some((1, 0))),
                changed("nuevo ñ.ts", ChangeStatus::Untracked, None),
            ]
        );
    }

    #[test]
    fn state_of_a_subfolder_lists_its_files_relative_to_it() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        let sub = d.join("módulo");
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("x.ts"), "1\n").unwrap();
        commit_all(d, "more");
        fs::write(sub.join("x.ts"), "1\n2\n").unwrap();
        fs::write(d.join("a.ts"), "changed").unwrap();

        let changes = changes_of(&sub);

        assert_eq!(changes.total, 1);
        assert_eq!(
            changes.files,
            vec![changed("x.ts", ChangeStatus::Modified, Some((1, 0)))]
        );
    }

    #[test]
    fn state_before_the_first_commit_has_no_commit_and_no_counts() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !git_ok(d, &["init", "-q"]) {
            return;
        }
        fs::write(d.join("f.ts"), "1\n").unwrap();
        assert!(git_ok(d, &["add", "f.ts"]));

        let state = state(d).unwrap().unwrap();

        assert!(state.head.branch.is_some());
        assert_eq!(state.head.commit, None);
        assert_eq!(
            state.changes.unwrap().files,
            vec![changed("f.ts", ChangeStatus::Added, None)]
        );
    }

    #[test]
    fn state_on_a_detached_head_has_no_branch() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        assert!(git_ok(d, &["checkout", "-q", "--detach"]));

        let state = state(d).unwrap().unwrap();

        assert_eq!(state.head.branch, None);
        assert!(state.head.commit.is_some());
        assert_eq!(state.changes.unwrap().total, 0);
    }

    #[test]
    fn state_lists_at_most_1000_files_and_counts_all() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        for i in 0..=MAX_CHANGED_FILES {
            fs::write(d.join(format!("f{i}.txt")), "").unwrap();
        }

        let changes = changes_of(d);

        assert_eq!(changes.total, MAX_CHANGED_FILES + 1);
        assert_eq!(changes.files.len(), MAX_CHANGED_FILES);
    }

    #[test]
    fn state_serializes_in_camel_case_and_omits_missing_counts() {
        let state = GitState {
            head: RepoHead {
                branch: None,
                commit: Some("abc".into()),
                committed_at: Some(5),
            },
            changes: Some(Changes {
                total: 2,
                files: vec![
                    changed("a.ts", ChangeStatus::Modified, Some((1, 2))),
                    changed("b.ts", ChangeStatus::Untracked, None),
                ],
            }),
        };
        assert_eq!(
            serde_json::to_string(&state).unwrap(),
            r#"{"branch":null,"commit":"abc","committedAt":5,"changes":{"total":2,"files":[{"path":"a.ts","status":"modified","added":1,"deleted":2},{"path":"b.ts","status":"untracked"}]}}"#
        );
    }

    const EVIL_CLEAN: &str = "echo > filter-ran && cat";

    /// A repo with a clean filter that a content compare of `a.ts` would run: the attribute is set
    /// and the modified time of the file changed, not its content.
    fn repo_with_evil_filter(d: &Path) -> bool {
        if !committed_repo(d) {
            return false;
        }
        assert!(git_ok(d, &["config", "filter.evil.clean", EVIL_CLEAN]));
        fs::write(d.join(".gitattributes"), "*.ts filter=evil\n").unwrap();
        let later = SystemTime::now() + Duration::from_secs(60);
        fs::File::options()
            .write(true)
            .open(d.join("a.ts"))
            .unwrap()
            .set_modified(later)
            .unwrap();
        true
    }

    #[test]
    fn a_clean_filter_of_the_repo_does_not_run_for_state_or_diff() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !repo_with_evil_filter(d) {
            return;
        }

        let state = state(d).unwrap().unwrap();
        let diff = diff(d, "a.ts");

        assert_eq!(state.changes, None);
        assert!(state.head.commit.is_some());
        assert!(diff.unwrap_err().to_string().contains("filter driver"));
        assert!(!d.join("filter-ran").exists());
    }

    #[test]
    fn diff_shows_a_change_and_a_deleted_file_also_in_a_deleted_folder() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        fs::create_dir(d.join("sub")).unwrap();
        fs::write(d.join("sub/x.ts"), "x\n").unwrap();
        commit_all(d, "more");
        fs::write(d.join("a.ts"), "changed").unwrap();
        fs::remove_dir_all(d.join("sub")).unwrap();

        let changed = diff(d, "a.ts").unwrap();
        let deleted = diff(d, "sub/x.ts").unwrap();

        assert!(
            changed.contains("-1") && changed.contains("+changed"),
            "{changed}"
        );
        assert!(deleted.contains("-x"), "{deleted}");
    }

    #[test]
    fn diff_refuses_a_path_outside_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        for rel in ["../x", "a/../../x", d.to_str().unwrap()] {
            assert!(
                diff(d, rel)
                    .unwrap_err()
                    .to_string()
                    .contains("inside the repo"),
                "{rel}"
            );
        }
    }

    #[test]
    fn diff_over_one_megabyte_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        fs::write(d.join("a.ts"), "x".repeat(1_100_000)).unwrap();
        assert_eq!(
            diff(d, "a.ts").unwrap_err().to_string(),
            "The diff of a.ts is too large"
        );
    }

    /// Makes `d` a repo with the branch `feature` at its commit; returns the branch checked out.
    fn repo_with_feature_branch(d: &Path) -> Option<String> {
        if !committed_repo(d) {
            return None;
        }
        assert!(git_ok(d, &["branch", "feature"]));
        current_branch(d)
    }

    #[test]
    fn switch_to_a_remote_branch_creates_a_tracking_branch() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original");
        fs::create_dir(&original).unwrap();
        let Some(base) = repo_with_feature_branch(&original) else {
            return;
        };
        let copy = dir.path().join("copy");
        assert!(git_ok(
            dir.path(),
            &["clone", "-q", "original", copy.to_str().unwrap()]
        ));

        let listed = branches(&copy).unwrap();
        switch(&copy, BranchKind::Remote, "origin/feature").unwrap();

        // No `origin/HEAD`, and no `origin/<base>`, which has a local branch.
        assert_eq!(listed.local, vec![base]);
        assert_eq!(listed.remote, vec!["origin/feature".to_string()]);
        assert_eq!(current_branch(&copy), Some("feature".to_string()));
        assert_eq!(
            git(&copy, &["config", "branch.feature.remote"]).as_deref(),
            Some("origin\n")
        );
    }

    #[test]
    fn switch_carries_an_uncommitted_change() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if repo_with_feature_branch(d).is_none() {
            return;
        }
        fs::write(d.join("a.ts"), "mine").unwrap();
        switch(d, BranchKind::Local, "feature").unwrap();
        assert_eq!(current_branch(d), Some("feature".to_string()));
        assert_eq!(fs::read_to_string(d.join("a.ts")).unwrap(), "mine");
    }

    #[test]
    fn switch_on_a_conflict_fails_and_leaves_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let Some(base) = repo_with_feature_branch(d) else {
            return;
        };
        assert!(git_ok(d, &["checkout", "-q", "feature"]));
        fs::write(d.join("a.ts"), "feature").unwrap();
        commit_all(d, "feature");
        assert!(git_ok(d, &["checkout", "-q", &base]));
        fs::write(d.join("a.ts"), "mine").unwrap();

        let error = switch(d, BranchKind::Local, "feature").unwrap_err();

        assert!(error.to_string().contains("overwritten"), "{error}");
        assert_eq!(fs::read_to_string(d.join("a.ts")).unwrap(), "mine");
        assert_eq!(current_branch(d), Some(base));
    }

    #[test]
    fn switch_does_not_overwrite_an_ignored_file() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        fs::write(d.join(".gitignore"), "secret.txt\n").unwrap();
        commit_all(d, "ignore");
        let base = current_branch(d).unwrap();
        assert!(git_ok(d, &["checkout", "-q", "-b", "feature"]));
        fs::write(d.join("secret.txt"), "tracked").unwrap();
        assert!(git_ok(d, &["add", "-f", "secret.txt"]));
        commit_all(d, "secret");
        assert!(git_ok(d, &["checkout", "-q", &base]));
        fs::write(d.join("secret.txt"), "local").unwrap();

        assert!(switch(d, BranchKind::Local, "feature").is_err());

        assert_eq!(fs::read_to_string(d.join("secret.txt")).unwrap(), "local");
        assert_eq!(current_branch(d), Some(base));
    }

    #[test]
    fn switch_does_not_run_a_hook_of_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if repo_with_feature_branch(d).is_none() {
            return;
        }
        let hook = d.join(".git/hooks/post-checkout");
        fs::write(&hook, "#!/bin/sh\ntouch hook-ran\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        }

        switch(d, BranchKind::Local, "feature").unwrap();

        assert!(!d.join("hook-ran").exists());
    }

    #[test]
    fn switch_refuses_core_worktree_a_filter_an_option_name_and_an_unknown_branch() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let Some(base) = repo_with_feature_branch(d) else {
            return;
        };
        for name in ["-f", "--orphan"] {
            assert!(switch(d, BranchKind::Local, name).is_err(), "{name}");
        }
        let missing = switch(d, BranchKind::Local, "nope").unwrap_err();
        assert!(missing.to_string().contains("not found"), "{missing}");
        let remote_as_local = switch(d, BranchKind::Remote, "feature").unwrap_err();
        assert!(remote_as_local.to_string().contains("not found"));

        assert!(git_ok(d, &["config", "filter.evil.clean", EVIL_CLEAN]));
        let filter = switch(d, BranchKind::Local, "feature").unwrap_err();
        assert!(filter.to_string().contains("filter driver"), "{filter}");
        assert!(git_ok(d, &["config", "--unset", "filter.evil.clean"]));

        assert!(git_ok(d, &["config", "core.worktree", d.to_str().unwrap()]));
        let worktree = switch(d, BranchKind::Local, "feature").unwrap_err();
        assert!(worktree.to_string().contains("core.worktree"), "{worktree}");
        assert_eq!(current_branch(d), Some(base));
    }

    #[test]
    fn a_commit_without_a_time_keeps_its_hash() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        let tree = git(d, &["rev-parse", "HEAD^{tree}"]).unwrap();
        let object = format!(
            "tree {}\nauthor t <t@t>\ncommitter t <t@t>\n\nx\n",
            tree.trim()
        );
        fs::write(d.join("commit.txt"), object).unwrap();
        let sha = git(
            d,
            &[
                "hash-object",
                "-t",
                "commit",
                "-w",
                "--literally",
                "commit.txt",
            ],
        )
        .unwrap();
        assert!(git_ok(d, &["update-ref", "HEAD", sha.trim()]));

        let head = head(d).unwrap();
        assert_eq!(head.commit.as_deref(), Some(sha.trim()));
        assert_eq!(head.committed_at, None);
    }
}
