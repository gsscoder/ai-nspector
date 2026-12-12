//! Repo-specific cache in `<repo>/.ainspector/`: one JSON file per project, plus the cache key.
//! Never stores secrets (API key, base URL).
//! The repo controls that folder: a store file counts only when this app wrote it, which a record
//! in the app data folder proves.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::scan::{Project, Repo, scan_repo};
use crate::settings::{register_repo, settings_path};

const STORE_FOLDER: &str = ".ainspector";
pub(crate) const MODULES_FOLDER: &str = "modules";
pub(crate) const FLOWS_FOLDER: &str = "flows";
/// Largest store file read; far above the caches of large projects.
const MAX_STORE_BYTES: u64 = 32_000_000;
const RECORD_FILE: &str = "store-record.json";

/// Provenance record: canonical repo path → store file name → FNV-1a hash of the text the app
/// wrote there.
type Record = BTreeMap<String, BTreeMap<String, String>>;

static RECORD_PATH: OnceLock<PathBuf> = OnceLock::new();
/// Serializes the read-modify-write of the record file across threads.
static RECORD_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModuleFile {
    pub path: String,
    #[serde(default)]
    pub primary: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Module {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub purpose: String,
    pub files: Vec<ModuleFile>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModulesFile {
    pub project: String,
    pub cache_key: String,
    pub model: String,
    /// RFC 3339, UTC.
    pub generated_at: String,
    pub modules: Vec<Module>,
    /// Computed on load; always stored as `false`.
    #[serde(default)]
    pub outdated: bool,
    /// Seconds from the start of the generation to the save.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<u64>,
}

/// FNV-1a: stable across Rust versions (unlike `DefaultHasher`), so a stored key stays valid.
fn fnv<S: AsRef<str>>(parts: impl IntoIterator<Item = S>) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for part in parts {
        for byte in part.as_ref().bytes().chain([0]) {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    format!("{hash:016x}")
}

pub fn store_dir(repo: &Path) -> PathBuf {
    repo.join(STORE_FOLDER)
}

/// Sets the provenance record into `app_data_dir`, once at startup.
pub(crate) fn set_record_dir(app_data_dir: &Path) -> Result<(), AppError> {
    RECORD_PATH
        .set(app_data_dir.join(RECORD_FILE))
        .map_err(|_| AppError::Invalid("The store record location is already set.".into()))
}

fn record_path() -> Result<&'static Path, AppError> {
    // One record per test process, in the temp folder.
    #[cfg(test)]
    let path = Some(RECORD_PATH.get_or_init(|| {
        std::env::temp_dir().join(format!(
            "ainspector-test-{}-{RECORD_FILE}",
            std::process::id()
        ))
    }));
    #[cfg(not(test))]
    let path = RECORD_PATH.get();
    path.map(PathBuf::as_path)
        .ok_or_else(|| AppError::Invalid("The store record location is not set.".into()))
}

/// A missing or damaged record file is an empty record: every store file then counts as absent
/// until the app writes it again.
fn read_record(path: &Path) -> Result<Record, AppError> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or_default()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Record::new()),
        Err(e) => Err(AppError::Io(format!("Cannot read {}", path.display()), e)),
    }
}

/// Records the hash of each store file the app just wrote into the store of the canonical repo
/// `root`.
fn record_writes(root: &Path, files: &[(&str, &str)]) -> Result<(), AppError> {
    let path = record_path()?;
    let _lock = RECORD_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let mut record = read_record(path)?;
    let hashes = record
        .entry(root.to_string_lossy().into_owned())
        .or_default();
    for (name, text) in files {
        hashes.insert((*name).to_string(), fnv([text]));
    }
    let json = serde_json::to_string_pretty(&record)
        .map_err(|e| AppError::Json("Cannot serialize the store record".into(), e))?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| AppError::Io(format!("Cannot create {}", dir.display()), e))?;
    }
    let temp = temp_path(path);
    write_new(&temp, &json)?;
    fs::rename(&temp, path).map_err(|e| AppError::Io(format!("Cannot write {}", path.display()), e))
}

fn recorded_hash(root: &Path, name: &str) -> Result<Option<String>, AppError> {
    let mut record = read_record(record_path()?)?;
    Ok(record
        .remove(root.to_string_lossy().as_ref())
        .and_then(|mut hashes| hashes.remove(name)))
}

fn canonical_repo(repo: &Path) -> Result<PathBuf, AppError> {
    repo.canonicalize()
        .map_err(|e| AppError::Io(format!("Cannot open the repo folder {}", repo.display()), e))
}

/// The folder (below the repo) and the file name of the store file `name`.
fn store_location(name: &str) -> (PathBuf, &str) {
    match name.rsplit_once('/') {
        Some((folder, file)) => (Path::new(STORE_FOLDER).join(folder), file),
        None => (PathBuf::from(STORE_FOLDER), name),
    }
}

/// Whether `repo/rel` is a real folder: its canonical path is the canonical repo `root` joined
/// with `rel`, so no part of it is a link. False when it is missing.
fn is_real_dir(root: &Path, repo: &Path, rel: &Path) -> io::Result<bool> {
    match repo.join(rel).canonicalize() {
        Ok(dir) => Ok(dir == root.join(rel) && dir.is_dir()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Creates `repo/rel` when missing; an error unless it is a real folder (`is_real_dir`).
fn create_real_dir(root: &Path, repo: &Path, rel: &Path) -> Result<PathBuf, AppError> {
    let dir = repo.join(rel);
    let real = match fs::create_dir(&dir) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => Err(e),
        _ => is_real_dir(root, repo, rel),
    };
    match real {
        Ok(true) => Ok(dir),
        Ok(false) => Err(AppError::Invalid(format!(
            "{} is not a folder inside the repo",
            dir.display()
        ))),
        Err(e) => Err(AppError::Io(
            format!("Cannot write to {}", dir.display()),
            e,
        )),
    }
}

/// Creates `<repo>/.ainspector/` and, only when absent, its `.gitignore` with `*`.
fn ensure_store_dir(root: &Path, repo: &Path) -> Result<(), AppError> {
    let dir = create_real_dir(root, repo, Path::new(STORE_FOLDER))?;
    let ignore = dir.join(".gitignore");
    // `create_new` fails on any entry, a dangling link included.
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&ignore)
    {
        Ok(mut file) => file.write_all(b"*\n"),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e),
    }
    .map_err(|e| AppError::Io(format!("Cannot write {}", ignore.display()), e))
}

fn temp_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".tmp");
    PathBuf::from(name)
}

/// Writes `text` to the new file `temp`. A stale entry of a failed run goes first (a link itself,
/// never its target); the create then fails on any entry, a link included.
fn write_new(temp: &Path, text: &str) -> Result<(), AppError> {
    let error = |e: io::Error| AppError::Io(format!("Cannot write {}", temp.display()), e);
    match fs::remove_file(temp) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(error(e)),
        _ => {}
    }
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temp)
        .and_then(|mut file| file.write_all(text.as_bytes()))
        .map_err(error)
}

/// Writes `files` (name below `.ainspector`, `/`-separated, and text) into the store of `repo`,
/// then records their hashes. Each file goes to a new temp file; only when all are written, each
/// is renamed over its target, so a failed write leaves the old files untouched. A rename
/// replaces a link, never follows it.
pub(crate) fn write_store_files(repo: &Path, files: &[(&str, &str)]) -> Result<(), AppError> {
    let root = canonical_repo(repo)?;
    ensure_store_dir(&root, repo)?;
    let mut renames = Vec::with_capacity(files.len());
    for (name, text) in files {
        let (dir, file) = store_location(name);
        let target = create_real_dir(&root, repo, &dir)?.join(file);
        let temp = temp_path(&target);
        write_new(&temp, text)?;
        renames.push((temp, target));
    }
    for (temp, target) in &renames {
        fs::rename(temp, target)
            .map_err(|e| AppError::Io(format!("Cannot write {}", target.display()), e))?;
    }
    record_writes(&root, files)
}

/// Text of the store file `name` (below `.ainspector`, `/`-separated) when this app wrote it: a
/// regular file in a real store folder whose hash is the one in the record. `None` for a missing
/// file and for any other file: it counts as absent.
pub(crate) fn read_store_file(repo: &Path, name: &str) -> Result<Option<String>, AppError> {
    let (dir, file) = store_location(name);
    let path = repo.join(&dir).join(file);
    let error = |e: io::Error| AppError::Io(format!("Cannot read {}", path.display()), e);
    let root = canonical_repo(repo)?;
    if !is_real_dir(&root, repo, &dir).map_err(error)? {
        return Ok(None);
    }
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    // The app writes only regular files below the cap: a link, a folder, a device or a larger
    // file is not one of them.
    if !meta.is_file() || meta.len() > MAX_STORE_BYTES {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    File::open(&path)
        .and_then(|opened| opened.take(MAX_STORE_BYTES).read_to_end(&mut bytes))
        .map_err(error)?;
    let Ok(text) = String::from_utf8(bytes) else {
        return Ok(None);
    };
    let recorded = recorded_hash(&root, name)?;
    Ok((recorded.as_deref() == Some(fnv([&text]).as_str())).then_some(text))
}

fn slug_and_hash(id: &str) -> String {
    let slug: String = id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    // The hash keeps `a/b` and `a_b` apart.
    format!("{slug}-{}", &fnv([id])[..8])
}

fn file_name(project_id: &str) -> String {
    format!("{}.json", slug_and_hash(project_id))
}

/// The store name of the cache file of one project in `folder`.
pub(crate) fn cache_file(folder: &str, project_id: &str) -> String {
    format!("{folder}/{}", file_name(project_id))
}

/// Stores `file` with `outdated` reset to `false`.
pub fn save(repo: &Path, project_id: &str, file: &mut ModulesFile) -> Result<(), AppError> {
    file.outdated = false;
    save_json(repo, MODULES_FOLDER, project_id, "modules", file)
}

pub fn load(repo: &Path, project_id: &str) -> Result<Option<ModulesFile>, AppError> {
    load_json(repo, MODULES_FOLDER, project_id, "modules")
}

/// Writes the cache file of one project into `folder` of the store.
/// `what` names the content in the error texts.
pub(crate) fn save_json<T: Serialize>(
    repo: &Path,
    folder: &str,
    project_id: &str,
    what: &str,
    value: &T,
) -> Result<(), AppError> {
    let json = serde_json::to_string_pretty(value)
        .map_err(|e| AppError::Json(format!("Cannot serialize the {what}"), e))?;
    write_store_files(repo, &[(&cache_file(folder, project_id), &json)])
}

/// Reads the cache file of one project from `folder` of the store; `None` when there is none
/// that this app wrote.
pub(crate) fn load_json<T: DeserializeOwned>(
    repo: &Path,
    folder: &str,
    project_id: &str,
    what: &str,
) -> Result<Option<T>, AppError> {
    let Some(text) = read_store_file(repo, &cache_file(folder, project_id))? else {
        return Ok(None);
    };
    serde_json::from_str(&text).map(Some).map_err(|e| {
        let path = store_dir(repo).join(folder).join(file_name(project_id));
        AppError::Json(
            format!("{} is damaged, regenerate the {what}", path.display()),
            e,
        )
    })
}

/// Runs `git` in `dir`; `None` when git is missing or the command fails.
/// The repo may be untrusted: its config must not run commands (`core.fsmonitor`), a bare repo
/// in it must not be used and the index must not be rewritten.
fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let mut command = Command::new("git");
    command
        .current_dir(dir)
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "safe.bareRepository=explicit",
        ])
        .args(args);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // no console window
    let output = command.output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Checked-out branch of the git repo that contains `dir`; `None` on a detached HEAD or when git fails.
fn current_branch(dir: &Path) -> Option<String> {
    let output = git(dir, &["branch", "--show-current"])?;
    let branch = output.trim();
    (!branch.is_empty()).then(|| branch.to_string())
}

#[tauri::command]
pub async fn open_repo(app: tauri::AppHandle, path: String) -> Result<Repo, AppError> {
    let settings_file = settings_path(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut repo = scan_repo(Path::new(&path))?;
        repo.branch = current_branch(Path::new(&path));
        let _ = settings_file.and_then(|file| register_repo(&file, &path));
        Ok(repo)
    })
    .await
    .map_err(|e| AppError::Platform("scanning did not finish".into(), e.into()))?
}

/// Hash of path, size and modified time of each file (relative to `base`).
fn fingerprint<'a>(base: &Path, files: impl Iterator<Item = &'a str>) -> String {
    let mut parts: Vec<String> = files
        .map(|rel| {
            let meta = fs::metadata(base.join(rel)).ok();
            let size = meta.as_ref().map_or(0, |m| m.len());
            let mtime = meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            format!("{rel}|{size}|{mtime}")
        })
        .collect();
    parts.sort();
    fnv(parts)
}

/// Whether the config of the repo itself (local and worktree scope, includes followed) defines a
/// filter driver; true when git cannot tell. A content compare runs the filter command of the
/// repo, so it must not run then. A user or system filter (git-lfs) counts as trusted.
fn defines_repo_filter(repo: &Path) -> bool {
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
        .any(|(scope, name)| {
            matches!(scope, "local" | "worktree")
                && name.starts_with("filter.")
                && [".clean", ".smudge", ".process"]
                    .iter()
                    .any(|key| name.ends_with(key))
        })
}

/// `git:<HEAD>`, `git:<HEAD>+fp:<changed files>` or `fp:<all project files>`.
pub fn cache_key(repo: &Path, project: &Project) -> String {
    let dir = repo.join(&project.root);
    if let Some(head) = git(repo, &["rev-parse", "HEAD"]).filter(|_| !defines_repo_filter(repo)) {
        let head = head.trim();
        // Paths relative to the project folder. Staged, unstaged and untracked changes.
        // `-z` keeps non-ASCII names unquoted.
        let changed = git(
            &dir,
            &[
                "diff",
                "-z",
                "--no-ext-diff",
                "--no-textconv",
                "--relative",
                "--name-only",
                "HEAD",
                "--",
                ".",
            ],
        )
        .zip(git(
            &dir,
            &["ls-files", "-z", "-o", "--exclude-standard", "--", "."],
        ));
        if let Some((tracked, untracked)) = changed {
            let all = format!("{tracked}{untracked}");
            let paths: Vec<&str> = all.split('\u{0}').filter(|l| !l.is_empty()).collect();
            return if paths.is_empty() {
                format!("git:{head}")
            } else {
                format!("git:{head}+fp:{}", fingerprint(&dir, paths.into_iter()))
            };
        }
    }
    format!(
        "fp:{}",
        fingerprint(repo, project.files.iter().map(String::as_str))
    )
}

pub fn now_rfc3339() -> String {
    rfc3339(SystemTime::now())
}

/// `time` as RFC 3339, UTC (no date crate needed).
pub fn rfc3339(time: SystemTime) -> String {
    let secs = time
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::scan::Language;

    /// Creates `link` to `target`; false when the OS refuses it (Windows without the symlink
    /// privilege), so the caller skips.
    pub(crate) fn symlink(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(target, link);
        #[cfg(windows)]
        let made = if target.is_dir() {
            std::os::windows::fs::symlink_dir(target, link)
        } else {
            std::os::windows::fs::symlink_file(target, link)
        };
        made.is_ok()
    }

    fn project(files: &[&str]) -> Project {
        Project {
            id: "package.json".into(),
            name: "demo".into(),
            language: Language::Typescript,
            languages: vec![Language::Typescript],
            role: crate::scan::Role::Unknown,
            frameworks: vec![],
            root: String::new(),
            files: files.iter().map(|f| f.to_string()).collect(),
        }
    }

    fn git_ok(dir: &Path, args: &[&str]) -> bool {
        git(dir, args).is_some()
    }

    #[test]
    fn save_creates_gitignore_and_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = ModulesFile {
            project: "demo".into(),
            cache_key: "fp:1".into(),
            model: "m".into(),
            generated_at: now_rfc3339(),
            modules: vec![Module {
                id: "a".into(),
                name: "A".into(),
                purpose: "p".into(),
                files: vec![ModuleFile {
                    path: "a.ts".into(),
                    primary: true,
                }],
            }],
            outdated: true,
            duration_secs: Some(12),
        };
        assert_eq!(load(dir.path(), "package.json").unwrap(), None);
        save(dir.path(), "package.json", &mut file).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join(".ainspector/.gitignore")).unwrap(),
            "*\n"
        );
        let loaded = load(dir.path(), "package.json").unwrap().unwrap();
        assert_eq!(loaded, file);
        assert!(!loaded.outdated);
        assert_eq!(loaded.duration_secs, Some(12));
    }

    fn modules_dir(repo: &Path) -> PathBuf {
        store_dir(repo).join(MODULES_FOLDER)
    }

    #[test]
    fn a_damaged_record_is_an_empty_record() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(RECORD_FILE);
        fs::write(&path, "{").unwrap();
        assert_eq!(read_record(&path).unwrap(), Record::new());
    }

    /// Writes `text` as the modules cache of `package.json` the way the app does, so it is recorded.
    fn write_cache(repo: &Path, text: &str) {
        let name = cache_file(MODULES_FOLDER, "package.json");
        write_store_files(repo, &[(&name, text)]).unwrap();
    }

    #[test]
    fn a_file_without_duration_secs_still_loads() {
        let dir = tempfile::tempdir().unwrap();
        write_cache(dir.path(), PLANTED);

        let loaded = load(dir.path(), "package.json").unwrap().unwrap();

        assert_eq!(loaded.duration_secs, None);
    }

    #[test]
    fn a_damaged_modules_file_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        write_cache(dir.path(), "{");

        let error = load(dir.path(), "package.json").unwrap_err().to_string();

        assert!(
            error.contains("is damaged, regenerate the modules"),
            "{error}"
        );
    }

    fn modules_file() -> ModulesFile {
        ModulesFile {
            project: "demo".into(),
            cache_key: "fp:1".into(),
            model: "m".into(),
            generated_at: "2023-11-14T22:13:20Z".into(),
            modules: vec![],
            outdated: false,
            duration_secs: None,
        }
    }

    const PLANTED: &str = r#"{"project":"demo","cacheKey":"fp:1","model":"m","generatedAt":"2023-11-14T22:13:20Z","modules":[]}"#;

    #[test]
    fn a_planted_cache_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(modules_dir(dir.path())).unwrap();
        fs::write(
            modules_dir(dir.path()).join(file_name("package.json")),
            PLANTED,
        )
        .unwrap();

        assert_eq!(load(dir.path(), "package.json").unwrap(), None);
    }

    #[test]
    fn a_cache_changed_after_the_write_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), "package.json", &mut modules_file()).unwrap();
        fs::write(
            modules_dir(dir.path()).join(file_name("package.json")),
            PLANTED.replace("fp:1", "fp:2"),
        )
        .unwrap();

        assert_eq!(load(dir.path(), "package.json").unwrap(), None);
    }

    #[test]
    fn a_cache_over_the_size_cap_is_not_read() {
        let dir = tempfile::tempdir().unwrap();
        let padding = " ".repeat(usize::try_from(MAX_STORE_BYTES).unwrap());
        let text = format!("{PLANTED}{padding}");
        write_cache(dir.path(), &text);

        assert_eq!(load(dir.path(), "package.json").unwrap(), None);
    }

    #[test]
    fn a_folder_on_the_cache_name_is_no_cache() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(modules_dir(dir.path()).join(file_name("package.json"))).unwrap();

        assert_eq!(load(dir.path(), "package.json").unwrap(), None);
    }

    #[test]
    fn a_linked_cache_is_not_read_and_a_save_replaces_the_link_not_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("bashrc");
        fs::write(&target, PLANTED).unwrap();
        let cache = modules_dir(dir.path()).join(file_name("package.json"));
        fs::create_dir_all(modules_dir(dir.path())).unwrap();
        if !symlink(&target, &cache) {
            return; // no symlink privilege
        }

        assert_eq!(load(dir.path(), "package.json").unwrap(), None);
        save(dir.path(), "package.json", &mut modules_file()).unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), PLANTED);
        assert!(!fs::symlink_metadata(&cache).unwrap().is_symlink());
        assert_eq!(
            load(dir.path(), "package.json").unwrap(),
            Some(modules_file())
        );
    }

    #[test]
    fn a_linked_store_folder_is_neither_read_nor_written() {
        for linked in [".ainspector", ".ainspector/modules"] {
            let dir = tempfile::tempdir().unwrap();
            let outside = tempfile::tempdir().unwrap();
            fs::create_dir_all(dir.path().join(linked).parent().unwrap()).unwrap();
            if !symlink(outside.path(), &dir.path().join(linked)) {
                return; // no symlink privilege
            }
            let planted = outside.path().join(file_name("package.json"));
            fs::write(&planted, PLANTED).unwrap();
            fs::create_dir(outside.path().join("modules")).unwrap();
            fs::write(
                outside
                    .path()
                    .join("modules")
                    .join(file_name("package.json")),
                PLANTED,
            )
            .unwrap();

            assert_eq!(load(dir.path(), "package.json").unwrap(), None, "{linked}");
            let error = save(dir.path(), "package.json", &mut modules_file())
                .unwrap_err()
                .to_string();

            assert!(error.contains("is not a folder inside the repo"), "{error}");
            assert_eq!(fs::read_to_string(&planted).unwrap(), PLANTED);
            assert!(!outside.path().join(".gitignore").exists(), "{linked}");
        }
    }

    #[test]
    fn a_dangling_gitignore_link_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("created-by-the-app");
        fs::create_dir(store_dir(dir.path())).unwrap();
        if !symlink(&target, &store_dir(dir.path()).join(".gitignore")) {
            return; // no symlink privilege
        }

        save(dir.path(), "package.json", &mut modules_file()).unwrap();

        assert!(!target.exists());
    }

    #[test]
    fn a_missing_duration_secs_is_not_serialized() {
        let file = ModulesFile {
            project: "demo".into(),
            cache_key: "fp:1".into(),
            model: "m".into(),
            generated_at: "2023-11-14T22:13:20Z".into(),
            modules: vec![],
            outdated: false,
            duration_secs: None,
        };

        let json = serde_json::to_string(&file).unwrap();

        assert!(!json.contains("durationSecs"), "{json}");
    }

    #[test]
    fn rfc3339_shape() {
        let now = now_rfc3339();
        assert_eq!(now.len(), 20);
        assert!(now.starts_with("20") && now.ends_with('Z'), "{now}");
    }

    #[test]
    fn rfc3339_formats_a_given_time() {
        let time = UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        assert_eq!(rfc3339(time), "2023-11-14T22:13:20Z");
    }

    #[test]
    fn no_git_uses_fingerprint_and_detects_change() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.ts"), "1").unwrap();
        let p = project(&["a.ts"]);
        let key = cache_key(dir.path(), &p);
        assert!(key.starts_with("fp:"), "{key}");
        assert_eq!(key, cache_key(dir.path(), &p));
        fs::write(dir.path().join("a.ts"), "12345").unwrap();
        assert_ne!(key, cache_key(dir.path(), &p));
    }

    fn committed_repo(d: &Path) -> bool {
        if !git_ok(d, &["init", "-q"]) {
            return false; // git not installed
        }
        fs::write(d.join("a.ts"), "1").unwrap();
        assert!(git_ok(d, &["add", "."]));
        assert!(git_ok(
            d,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-q",
                "-m",
                "x"
            ]
        ));
        true
    }

    #[test]
    fn git_key_changes_when_a_non_ascii_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        let p = project(&["a.ts", "módulo.ts"]);
        fs::write(d.join("módulo.ts"), "1").unwrap();
        let before = cache_key(d, &p);
        fs::write(d.join("módulo.ts"), "12345").unwrap();
        assert_ne!(before, cache_key(d, &p));
    }

    #[test]
    fn current_branch_is_the_checked_out_branch_and_none_on_a_detached_head() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        assert!(git_ok(d, &["checkout", "-q", "-b", "feature"]));
        assert_eq!(current_branch(d), Some("feature".to_string()));
        assert!(git_ok(d, &["checkout", "-q", "--detach"]));
        assert_eq!(current_branch(d), None);
    }

    #[test]
    fn git_does_not_run_the_fsmonitor_command_of_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        assert!(git_ok(
            d,
            &["config", "core.fsmonitor", "echo > fsmonitor-ran"]
        ));
        fs::write(d.join("a.ts"), "changed").unwrap();
        cache_key(d, &project(&["a.ts"]));
        assert!(!d.join("fsmonitor-ran").exists());
    }

    const EVIL_CLEAN: &str = "echo > filter-ran && cat";

    /// Applies the filter `evil` to `a.ts` and changes its modified time, not its content, so a
    /// content compare runs the clean filter.
    fn apply_evil_filter(d: &Path) {
        fs::write(d.join(".gitattributes"), "*.ts filter=evil\n").unwrap();
        let later = SystemTime::now() + std::time::Duration::from_secs(60);
        File::options()
            .write(true)
            .open(d.join("a.ts"))
            .unwrap()
            .set_modified(later)
            .unwrap();
    }

    #[test]
    fn cache_key_does_not_run_a_clean_filter_of_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        assert!(git_ok(d, &["config", "filter.evil.clean", EVIL_CLEAN]));
        apply_evil_filter(d);

        let key = cache_key(d, &project(&["a.ts"]));

        assert!(!d.join("filter-ran").exists());
        assert!(key.starts_with("fp:"), "{key}");
    }

    #[test]
    fn a_filter_in_an_included_repo_config_selects_the_fingerprint_key() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        fs::write(
            d.join(".git/evil.inc"),
            format!("[filter \"evil\"]\n\tclean = {EVIL_CLEAN}\n"),
        )
        .unwrap();
        assert!(git_ok(d, &["config", "include.path", "evil.inc"]));
        apply_evil_filter(d);

        let key = cache_key(d, &project(&["a.ts"]));

        assert!(!d.join("filter-ran").exists());
        assert!(key.starts_with("fp:"), "{key}");
    }

    #[test]
    fn git_clean_then_dirty() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        if !git_ok(d, &["init", "-q"]) {
            return; // git not installed
        }
        fs::write(d.join("a.ts"), "1").unwrap();
        assert!(git_ok(d, &["add", "."]));
        assert!(git_ok(
            d,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-q",
                "-m",
                "x"
            ]
        ));
        let p = project(&["a.ts"]);
        let clean = cache_key(d, &p);
        assert!(
            clean.starts_with("git:") && !clean.contains("+fp:"),
            "{clean}"
        );
        fs::write(d.join("a.ts"), "changed").unwrap();
        let dirty = cache_key(d, &p);
        assert!(
            dirty.starts_with(&clean) && dirty.contains("+fp:"),
            "{dirty}"
        );
    }
}
