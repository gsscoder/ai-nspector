//! Watch of the open repo. Reports which repo paths changed as the `repo-changed` event; the UI
//! reloads only the views it shows. Windows uses one recursive watch; elsewhere one non-recursive
//! watch per directory, so skipped directories do not use up `inotify` watches.

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;
use std::time::Duration;

use ignore::gitignore::Gitignore;
use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    Config, DebounceEventResult, DebouncedEvent, Debouncer, NoCache, new_debouncer_opt,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::agent_context::{is_agent_path, is_nested_instructions, watch_targets};
use crate::error::AppError;
use crate::git::git;
use crate::ops::run_blocking;
use crate::scan::{HIDDEN_DOC_DIRS, is_skipped_dir_path, relative_path};

const DEBOUNCE: Duration = Duration::from_millis(300);
/// A bigger batch (a `git checkout`, a formatter run) is reported as `all`: the list would cost
/// more than it saves.
const MAX_PATHS: usize = 500;
const EVENT: &str = "repo-changed";

/// No file ID cache: on Windows it would walk and keep every file, `node_modules` included.
type RepoDebouncer = Debouncer<RecommendedWatcher, NoCache>;

/// The watch of the active repo. Dropping the debouncer stops the watch and, through the closed
/// channel, its worker thread.
#[derive(Default)]
pub struct RepoWatch(Mutex<ActiveWatch>);

#[derive(Default)]
struct ActiveWatch {
    /// Grows with each start and stop; only the newest start installs its watch.
    generation: u64,
    debouncer: Option<Arc<Mutex<RepoDebouncer>>>,
}

impl RepoWatch {
    fn lock(&self) -> MutexGuard<'_, ActiveWatch> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stops the watch and returns the generation of a start that follows.
    fn stop(&self) -> u64 {
        let mut active = self.lock();
        active.generation += 1;
        active.debouncer = None;
        active.generation
    }

    fn install(&self, generation: u64, debouncer: Arc<Mutex<RepoDebouncer>>) {
        let mut active = self.lock();
        if active.generation == generation {
            active.debouncer = Some(debouncer);
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RepoChanged {
    root: String,
    /// Repo-relative, `/` separators. Empty when `all`.
    paths: Vec<String>,
    /// Events were lost or too many: every path may have changed.
    all: bool,
    /// The git state can differ: `HEAD`, `index`, `packed-refs` or `refs/**` of the git folder
    /// changed, or a tracked file in a folder that the views do not show.
    git: bool,
    /// The repo must be scanned again: a file was created, removed or renamed, or a file that
    /// directs AI agents or a `.gitignore` changed.
    structural: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Change {
    /// A repo-relative path with `/` separators.
    Source(String),
    Git,
}

/// The git folders of the repo. They differ in a linked worktree, and lie outside the root there
/// and when the root is a subfolder of the git repo.
struct GitDirs {
    /// Holds `HEAD` and `index`.
    own: PathBuf,
    /// Holds `packed-refs` and `refs`.
    common: PathBuf,
}

impl GitDirs {
    /// Falls back to `<root>/.git` without git.
    fn find(root: &Path) -> Self {
        let dot_git = root.join(".git");
        if !dot_git.is_dir()
            && let Some(output) = git(
                root,
                &[
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-dir",
                    "--git-common-dir",
                ],
            )
            && let Some((own, common)) = output.trim().split_once('\n')
        {
            return Self {
                own: PathBuf::from(own),
                common: PathBuf::from(common),
            };
        }
        Self {
            own: dot_git.clone(),
            common: dot_git,
        }
    }

    fn refs(&self) -> PathBuf {
        self.common.join("refs")
    }

    fn is_signal(&self, path: &Path) -> bool {
        path == self.own.join("HEAD")
            || path == self.own.join("index")
            || path == self.common.join("packed-refs")
            || path.starts_with(self.refs())
    }
}

/// The tracked files that the source rules drop, and their folders below the root.
fn dropped_tracked_paths(filter: &Filter) -> BTreeSet<PathBuf> {
    let mut found = BTreeSet::new();
    let listed = git(&filter.root, &["ls-files", "-z"]).unwrap_or_default();
    for file in listed.split('\0').filter(|file| !file.is_empty()) {
        let path = filter.root.join(file);
        if file.starts_with(".ainspector/") || filter.source_path(&path, false).is_some() {
            continue;
        }
        found.extend(
            path.ancestors()
                .take_while(|ancestor| *ancestor != filter.root)
                .map(Path::to_path_buf),
        );
    }
    found
}

/// Decides which changed paths matter: the walk skip rules, the root `.gitignore`, the few git
/// files that tell a commit or a branch switch, the tracked files that the rules drop and the
/// `watch_targets` of the agent files.
struct Filter {
    root: PathBuf,
    gitignore: Gitignore,
    git: GitDirs,
    /// See `dropped_tracked_paths`; read once per watch.
    tracked: BTreeSet<PathBuf>,
    /// Repo-relative; see `add_extra_targets`.
    extra_targets: BTreeSet<PathBuf>,
}

impl Filter {
    fn new(root: &Path) -> Self {
        // A missing or partly invalid `.gitignore` still gives a matcher with its valid lines.
        let (gitignore, _) = Gitignore::new(root.join(".gitignore"));
        let mut filter = Self {
            root: root.to_path_buf(),
            gitignore,
            git: GitDirs::find(root),
            tracked: BTreeSet::new(),
            extra_targets: BTreeSet::new(),
        };
        filter.add_extra_targets();
        filter.tracked = dropped_tracked_paths(&filter);
        filter
    }

    /// Reads the targets again and returns the folders of the new targets. An old target stays, so
    /// its removal is still reported.
    fn add_extra_targets(&mut self) -> Vec<PathBuf> {
        let mut new_dirs = Vec::new();
        for target in watch_targets(&self.root).into_iter().map(PathBuf::from) {
            if !self.extra_targets.contains(&target) {
                new_dirs.extend(target.ancestors().skip(1).map(|dir| self.root.join(dir)));
                self.extra_targets.insert(target);
            }
        }
        new_dirs
    }

    /// `None` for a path that does not matter.
    fn classify(&self, path: &Path) -> Option<Change> {
        if self.git.is_signal(path) {
            return Some(Change::Git);
        }
        let relative = path.strip_prefix(&self.root).ok()?;
        if path.starts_with(&self.git.common) || relative.starts_with(".git") {
            return None;
        }
        if let Some(source) = self.source_path(path, path.is_dir()) {
            return Some(Change::Source(source));
        }
        let tracked = self.tracked.contains(path)
            || path
                .parent()
                .is_some_and(|parent| self.tracked.contains(parent));
        tracked.then_some(Change::Git)
    }

    /// The repo-relative text of a path that no skipped or ignored directory holds. A file that
    /// directs AI agents, a `.gitignore` next to it and an extra target count also when they are
    /// hidden or ignored.
    fn source_path(&self, path: &Path, is_dir: bool) -> Option<String> {
        let relative = path.strip_prefix(&self.root).ok()?;
        if self.extra_targets.iter().any(|t| t.starts_with(relative)) {
            return relative_path(&self.root, path);
        }
        let is_agent = is_agent_path(relative)
            || (relative.ends_with(".gitignore") && relative.parent().is_some_and(is_agent_path));
        let dir_count = relative
            .components()
            .count()
            .saturating_sub(usize::from(!is_dir));
        let mut dir = self.root.clone();
        for (index, part) in relative.components().take(dir_count).enumerate() {
            dir.push(part);
            let hidden = !is_agent
                && part.as_os_str().to_string_lossy().starts_with('.')
                && !(index == 0 && HIDDEN_DOC_DIRS.iter().any(|d| part.as_os_str() == *d));
            if hidden || is_skipped_dir_path(&dir) {
                return None;
            }
        }
        if !is_agent
            && self
                .gitignore
                .matched_path_or_any_parents(relative, is_dir)
                .is_ignore()
        {
            return None;
        }
        relative_path(&self.root, path)
    }

    /// Whether a directory below the root is worth a watch.
    fn allows_dir(&self, dir: &Path) -> bool {
        dir.strip_prefix(&self.root)
            .is_ok_and(|relative| !relative.as_os_str().is_empty())
            && self.source_path(dir, true).is_some()
    }

    /// Whether a directory that holds no source can still change the git state.
    fn is_git_dir(&self, dir: &Path) -> bool {
        dir.starts_with(self.git.refs()) || self.tracked.contains(dir)
    }

    /// The directories to watch one by one: the allowed tree, the folders of dropped tracked
    /// files, the git folders and the tree of `refs`.
    fn watched_dirs(&self) -> Vec<PathBuf> {
        let mut dirs: BTreeSet<PathBuf> = self.dirs_below(&self.root).into_iter().collect();
        dirs.extend(self.dirs_below(&self.git.refs()));
        dirs.extend([self.git.own.clone(), self.git.common.clone()]);
        dirs.into_iter().filter(|dir| dir.is_dir()).collect()
    }

    fn dirs_below(&self, start: &Path) -> Vec<PathBuf> {
        collect_dirs(start, |dir| self.allows_dir(dir) || self.is_git_dir(dir))
    }
}

/// `start` and every readable directory below it that `keep` accepts; symlinks are not followed.
fn collect_dirs(start: &Path, keep: impl Fn(&Path) -> bool) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut pending = vec![start.to_path_buf()];
    while let Some(dir) = pending.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        pending.extend(
            entries
                .flatten()
                .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
                .map(|entry| entry.path())
                .filter(|path| keep(path)),
        );
        found.push(dir);
    }
    found
}

fn is_structural(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    )
}

/// What one debounced batch of events means for the UI.
#[derive(Default)]
struct Batch {
    paths: BTreeSet<String>,
    all: bool,
    git: bool,
    structural: bool,
    /// Directories that appeared; per-directory watches must add them.
    created_dirs: Vec<PathBuf>,
}

impl Batch {
    fn lost() -> Self {
        Self {
            all: true,
            ..Self::default()
        }
    }

    fn from_events(filter: &Filter, events: &[DebouncedEvent]) -> Self {
        let mut batch = Self::default();
        for debounced in events {
            batch.add(filter, &debounced.event);
        }
        batch
    }

    fn add(&mut self, filter: &Filter, event: &Event) {
        if event.need_rescan() {
            self.all = true;
        }
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        for path in &event.paths {
            if path.is_dir() {
                self.add_dir(filter, &event.kind, path);
                continue;
            }
            match filter.classify(path) {
                Some(Change::Source(relative)) => {
                    let changed = Path::new(&relative);
                    self.structural |= is_structural(&event.kind)
                        || is_agent_path(changed)
                        || is_nested_instructions(changed)
                        || changed.ends_with(".gitignore");
                    self.paths.insert(relative);
                }
                Some(Change::Git) => self.git = true,
                None => {}
            }
        }
    }

    /// A new directory may already hold files whose own events came before its watch: all paths
    /// are stale.
    fn add_dir(&mut self, filter: &Filter, kind: &EventKind, dir: &Path) {
        if !is_structural(kind) {
            return;
        }
        if filter.allows_dir(dir) {
            self.all = true;
            self.structural = true;
        } else if filter.is_git_dir(dir) {
            self.git = true;
        } else {
            return;
        }
        self.created_dirs.push(dir.to_path_buf());
    }

    fn into_payload(self, root: &str) -> Option<RepoChanged> {
        let all = self.all || self.paths.len() > MAX_PATHS;
        if !all && !self.git && !self.structural && self.paths.is_empty() {
            return None;
        }
        Some(RepoChanged {
            root: root.to_owned(),
            paths: if all {
                Vec::new()
            } else {
                self.paths.into_iter().collect()
            },
            all,
            git: self.git,
            structural: self.structural,
        })
    }
}

fn watch_error(path: &Path, source: notify::Error) -> AppError {
    AppError::Platform(format!("Cannot watch {}", path.display()), source.into())
}

fn lock(debouncer: &Mutex<RepoDebouncer>) -> MutexGuard<'_, RepoDebouncer> {
    debouncer.lock().unwrap_or_else(PoisonError::into_inner)
}

fn watch_paths(
    debouncer: &Mutex<RepoDebouncer>,
    dirs: &[PathBuf],
    mode: RecursiveMode,
) -> Result<(), AppError> {
    let mut guard = lock(debouncer);
    for dir in dirs {
        // A folder that does not exist (vanished since it was listed, no `refs`) reports nothing.
        if let Err(error) = guard.watch(dir, mode)
            && dir.exists()
        {
            return Err(watch_error(dir, error));
        }
    }
    Ok(())
}

/// Passes the batch to `report` and, where watches are per directory, adds the new directories.
/// Until this loop ends (the channel closes with the debouncer) it owns the batch handling.
fn run_worker(
    report: impl Fn(RepoChanged),
    filter: &mut Filter,
    root: &str,
    events: &Receiver<DebounceEventResult>,
    debouncer: &Weak<Mutex<RepoDebouncer>>,
) {
    for result in events {
        let mut new_dirs = filter.add_extra_targets();
        let mut batch = match result {
            Ok(events) => Batch::from_events(filter, &events),
            Err(_) => Batch::lost(),
        };
        if !cfg!(windows) && !(new_dirs.is_empty() && batch.created_dirs.is_empty()) {
            new_dirs.extend(batch.created_dirs.iter().flat_map(|d| filter.dirs_below(d)));
            // A failed watch means later events of that directory are lost.
            let watched = debouncer.upgrade().is_some_and(|debouncer| {
                watch_paths(&debouncer, &new_dirs, RecursiveMode::NonRecursive).is_ok()
            });
            batch.all |= !watched;
        }
        if let Some(payload) = batch.into_payload(root) {
            report(payload);
        }
    }
}

fn start(
    repo_path: String,
    report: impl Fn(RepoChanged) + Send + 'static,
) -> Result<Arc<Mutex<RepoDebouncer>>, AppError> {
    let root = PathBuf::from(&repo_path);
    if !root.is_dir() {
        return Err(AppError::Invalid(format!(
            "Cannot watch {repo_path}: it is not a folder"
        )));
    }
    let (sender, events) = mpsc::channel();
    let config = Config::default().with_timeout(DEBOUNCE);
    let debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(config, sender, NoCache)
        .map_err(|e| watch_error(&root, e))?;
    let debouncer = Arc::new(Mutex::new(debouncer));
    let mut filter = Filter::new(&root);
    if cfg!(windows) {
        watch_paths(
            &debouncer,
            std::slice::from_ref(&root),
            RecursiveMode::Recursive,
        )?;
        let git = &filter.git;
        if !git.common.starts_with(&root) {
            let git_dirs = [git.own.clone(), git.common.clone()];
            watch_paths(&debouncer, &git_dirs, RecursiveMode::NonRecursive)?;
            watch_paths(&debouncer, &[git.refs()], RecursiveMode::Recursive)?;
        }
    } else {
        watch_paths(
            &debouncer,
            &filter.watched_dirs(),
            RecursiveMode::NonRecursive,
        )?;
    }
    let weak = Arc::downgrade(&debouncer);
    thread::Builder::new()
        .name("repo-watch".into())
        .spawn(move || run_worker(report, &mut filter, &repo_path, &events, &weak))
        .map_err(|e: io::Error| AppError::Io("Cannot start the repo watch".into(), e))?;
    Ok(debouncer)
}

/// Watches `repo_path` and stops the watch of the previous repo.
#[tauri::command]
pub async fn watch_repo(
    app: AppHandle,
    state: State<'_, RepoWatch>,
    repo_path: String,
) -> Result<(), AppError> {
    let generation = state.stop();
    let report = move |payload| {
        // Best effort: a window that is gone has no use for the event.
        let _ = app.emit(EVENT, payload);
    };
    let debouncer = run_blocking(move || start(repo_path, report)).await?;
    state.install(generation, debouncer);
    Ok(())
}

#[tauri::command]
pub fn unwatch_repo(state: State<'_, RepoWatch>) -> Result<(), AppError> {
    state.stop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::link_file;
    use crate::git::{commit_all, committed_repo, git_ok};
    use notify::event::{AccessKind, CreateKind, DataChange, Flag, RemoveKind, RenameMode};
    use std::sync::mpsc::RecvTimeoutError;
    use std::time::Instant;
    use tempfile::tempdir;

    const EVENT_TIMEOUT: Duration = Duration::from_secs(10);
    const EDIT: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Any));

    fn filter_with_gitignore(text: &str) -> (tempfile::TempDir, Filter) {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(".gitignore"), text).unwrap();
        let filter = Filter::new(dir.path());
        (dir, filter)
    }

    #[test]
    fn only_the_newest_watch_start_installs() {
        let repo = Watched::new(&["a.rs"]);
        let watch = RepoWatch::default();
        let older = watch.stop();
        let newer = watch.stop();
        watch.install(older, repo.debouncer.clone());
        assert!(watch.lock().debouncer.is_none());
        watch.install(newer, repo.debouncer);
        assert!(watch.lock().debouncer.is_some());
    }

    #[test]
    fn keeps_a_source_file_with_a_slash_path() {
        let (dir, filter) = filter_with_gitignore("");
        let path = dir.path().join("src").join("main.rs");
        assert_eq!(
            filter.classify(&path),
            Some(Change::Source("src/main.rs".into()))
        );
    }

    #[test]
    fn drops_a_file_in_a_skipped_dir() {
        let (dir, filter) = filter_with_gitignore("");
        let path = dir.path().join("node_modules").join("pkg").join("index.js");
        assert_eq!(filter.classify(&path), None);
    }

    #[test]
    fn drops_a_gitignored_file_and_the_files_of_a_gitignored_dir() {
        let (dir, filter) = filter_with_gitignore("*.log\ngenerated/\n");
        assert_eq!(filter.classify(&dir.path().join("debug.log")), None);
        assert_eq!(
            filter.classify(&dir.path().join("generated").join("a.ts")),
            None
        );
    }

    #[test]
    fn keeps_the_git_files_that_tell_a_commit() {
        let (dir, filter) = filter_with_gitignore("");
        let git = dir.path().join(".git");
        for relative in ["HEAD", "index", "packed-refs", "refs/heads/feature/x"] {
            assert_eq!(filter.classify(&git.join(relative)), Some(Change::Git));
        }
    }

    #[test]
    fn drops_other_git_files() {
        let (dir, filter) = filter_with_gitignore("");
        let git = dir.path().join(".git");
        for relative in ["objects/ab/cdef", "index.lock", "config", "logs/HEAD"] {
            assert_eq!(filter.classify(&git.join(relative)), None);
        }
    }

    #[test]
    fn drops_the_cache_dir() {
        let (dir, filter) = filter_with_gitignore("");
        let path = dir.path().join(".ainspector").join("modules.json");
        assert_eq!(filter.classify(&path), None);
    }

    #[test]
    fn keeps_a_doc_in_a_hidden_doc_dir_only_at_the_root() {
        let (dir, filter) = filter_with_gitignore("");
        let doc = Path::new(".github").join("README.md");
        assert!(filter.classify(&dir.path().join(&doc)).is_some());
        let nested = dir.path().join("pkg").join(doc);
        assert_eq!(filter.classify(&nested), None);
    }

    #[test]
    fn drops_a_path_outside_the_root() {
        let (_dir, filter) = filter_with_gitignore("");
        let other = tempdir().unwrap();
        assert_eq!(filter.classify(&other.path().join("a.rs")), None);
    }

    #[test]
    fn watches_the_allowed_tree_and_the_git_refs_only() {
        let (dir, filter) = filter_with_gitignore("generated/\n");
        for relative in [
            "src/deep",
            "node_modules/pkg",
            "generated",
            ".git/objects",
            ".git/refs/heads/feature",
        ] {
            fs::create_dir_all(dir.path().join(relative)).unwrap();
        }
        let mut watched: Vec<String> = filter
            .watched_dirs()
            .iter()
            .filter_map(|d| relative_path(dir.path(), d))
            .collect();
        watched.sort();
        assert_eq!(
            watched,
            [
                "",
                ".git",
                ".git/refs",
                ".git/refs/heads",
                ".git/refs/heads/feature",
                "src",
                "src/deep"
            ]
        );
    }

    #[test]
    fn a_batch_over_the_limit_becomes_all_without_paths() {
        let batch = Batch {
            paths: (0..=MAX_PATHS).map(|n| format!("f{n}.rs")).collect(),
            ..Batch::default()
        };
        let payload = batch.into_payload("/repo").unwrap();
        assert!(payload.all);
        assert!(payload.paths.is_empty());
    }

    #[test]
    fn an_empty_batch_sends_nothing_and_a_lost_batch_sends_all() {
        assert!(Batch::default().into_payload("/repo").is_none());
        let payload = Batch::lost().into_payload("/repo").unwrap();
        assert!(payload.all && !payload.git && !payload.structural);
    }

    #[test]
    fn a_git_signal_alone_sets_git_and_lists_no_path() {
        let batch = Batch {
            git: true,
            ..Batch::default()
        };
        let payload = batch.into_payload("/repo").unwrap();
        assert!(payload.git && !payload.all && payload.paths.is_empty());
    }

    fn batch_of(filter: &Filter, kind: EventKind, path: &Path) -> Batch {
        let mut batch = Batch::default();
        batch.add(filter, &Event::new(kind).add_path(path.to_path_buf()));
        batch
    }

    #[test]
    fn an_edit_lists_its_path_and_is_not_structural() {
        let (dir, filter) = filter_with_gitignore("");
        let batch = batch_of(&filter, EDIT, &dir.path().join("a.rs"));
        assert_eq!(batch.paths, BTreeSet::from(["a.rs".to_owned()]));
        assert!(!batch.structural && !batch.git && !batch.all);
    }

    #[test]
    fn a_created_removed_or_renamed_file_is_structural() {
        let (dir, filter) = filter_with_gitignore("");
        for kind in [
            EventKind::Create(CreateKind::File),
            EventKind::Remove(RemoveKind::File),
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
        ] {
            let batch = batch_of(&filter, kind, &dir.path().join("a.rs"));
            assert!(batch.structural, "{kind:?}");
            assert_eq!(batch.paths, BTreeSet::from(["a.rs".to_owned()]));
        }
    }

    #[test]
    fn a_created_git_ref_sets_git_and_is_not_structural() {
        let (dir, filter) = filter_with_gitignore("");
        let path = dir.path().join(".git/refs/heads/x");
        let batch = batch_of(&filter, EventKind::Create(CreateKind::File), &path);
        assert!(batch.git && !batch.structural && batch.paths.is_empty());
    }

    #[test]
    fn an_access_or_an_ignored_path_sends_nothing() {
        let (dir, filter) = filter_with_gitignore("*.log\n");
        for (kind, name) in [
            (EventKind::Access(AccessKind::Read), "a.rs"),
            (EventKind::Create(CreateKind::File), "debug.log"),
        ] {
            let batch = batch_of(&filter, kind, &dir.path().join(name));
            assert!(batch.into_payload("/repo").is_none(), "{name}");
        }
    }

    #[test]
    fn an_edit_of_an_ignored_agent_file_is_structural() {
        let (dir, filter) = filter_with_gitignore(".claude/\nCLAUDE.local.md\n");
        for path in [
            ".claude/agents/x.md",
            "CLAUDE.local.md",
            "AGENTS.md",
            "pkg/AGENTS.md",
        ] {
            let batch = batch_of(&filter, EDIT, &dir.path().join(path));
            assert!(batch.structural, "{path}");
            assert_eq!(batch.paths, BTreeSet::from([path.to_owned()]));
        }
    }

    #[test]
    fn an_edit_of_a_gitignore_file_is_structural() {
        let (dir, filter) = filter_with_gitignore("");
        for path in [".gitignore", "pkg/.gitignore", ".claude/.gitignore"] {
            let batch = batch_of(&filter, EDIT, &dir.path().join(path));
            assert!(batch.structural, "{path}");
        }
        let hidden = dir.path().join(".idea/.gitignore");
        assert_eq!(filter.classify(&hidden), None);
    }

    /// `false` when the OS refuses to create the link. Windows does not follow a target with `/`.
    fn link_inside(root: &Path, target: &str, link: &str) -> bool {
        let native: PathBuf = Path::new(target).components().collect();
        link_file(&native, &root.join(link))
    }

    #[test]
    fn a_link_target_in_a_hidden_ignored_or_skipped_folder_is_reported() {
        let dir = tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        let links = [
            (".ai/deep/a.md", "CLAUDE.md"),
            ("generated/b.md", "AGENTS.md"),
            ("dist/c.md", "GEMINI.md"),
        ];
        fs::write(d.join(".gitignore"), "generated/\n").unwrap();
        for (target, link) in links {
            fs::create_dir_all(d.join(target).parent().unwrap()).unwrap();
            fs::write(d.join(target), "x").unwrap();
            if !link_inside(d, target, link) {
                return;
            }
        }
        commit_all(d, "y");
        let mut filter = Filter::new(d);
        let watched = filter.watched_dirs();
        for (target, _) in links {
            let path = d.join(target);
            let source = Some(Change::Source(target.into()));
            assert_eq!(filter.classify(&path), source, "{target}");
            assert!(watched.contains(&path.parent().unwrap().to_path_buf()));
            fs::remove_file(&path).unwrap();
            assert!(filter.add_extra_targets().is_empty());
            assert_eq!(filter.classify(&path), source, "removed {target}");
        }
        assert_eq!(filter.classify(&d.join(".ai/deep/other.md")), None);
    }

    #[test]
    fn other_content_of_an_agent_folder_stays_dropped() {
        let (dir, filter) = filter_with_gitignore(".claude/\n");
        for path in [
            ".claude/worktrees/x",
            ".claude/worktrees/x/AGENTS.md",
            ".claude/skills/s/node_modules/p/a.md",
            ".claude/skills/s/.git/index",
            "node_modules/p/AGENTS.md",
        ] {
            let batch = batch_of(&filter, EDIT, &dir.path().join(path));
            assert!(batch.into_payload("/repo").is_none(), "{path}");
        }
    }

    #[test]
    fn agent_folders_and_their_parents_get_a_watch() {
        let (dir, filter) = filter_with_gitignore(".claude/\n");
        for path in [".claude/agents", ".claude/worktrees/x", ".idea"] {
            fs::create_dir_all(dir.path().join(path)).unwrap();
        }
        let watched = filter.watched_dirs();
        assert!(watched.contains(&dir.path().join(".claude")));
        assert!(watched.contains(&dir.path().join(".claude").join("agents")));
        assert!(!watched.contains(&dir.path().join(".claude").join("worktrees")));
        assert!(!watched.contains(&dir.path().join(".idea")));
    }

    #[test]
    fn a_rescan_event_sets_all() {
        let (_dir, filter) = filter_with_gitignore("");
        let mut batch = Batch::default();
        batch.add(
            &filter,
            &Event::new(EventKind::Other).set_flag(Flag::Rescan),
        );
        assert!(batch.all);
    }

    #[test]
    fn only_a_new_allowed_dir_is_structural() {
        let (dir, filter) = filter_with_gitignore("");
        let source = dir.path().join("src");
        let skipped = dir.path().join("node_modules");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&skipped).unwrap();
        let create = EventKind::Create(CreateKind::Folder);

        let batch = batch_of(&filter, create, &source);
        assert!(batch.structural && batch.all && batch.paths.is_empty());
        assert_eq!(batch.created_dirs, std::slice::from_ref(&source));

        for (kind, path) in [(create, &skipped), (EDIT, &source)] {
            let batch = batch_of(&filter, kind, path);
            assert!(!batch.structural && batch.created_dirs.is_empty());
        }
    }

    /// Runs the real watch on a temporary repo; the watch stops on drop.
    struct Watched {
        dir: tempfile::TempDir,
        debouncer: Arc<Mutex<RepoDebouncer>>,
        payloads: Receiver<RepoChanged>,
    }

    impl Watched {
        /// `files` exist before the watch starts.
        fn new(files: &[&str]) -> Self {
            let dir = tempdir().unwrap();
            for file in files {
                let path = dir.path().join(file);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "old").unwrap();
            }
            let (sender, payloads) = mpsc::channel();
            let root = dir.path().to_str().unwrap().to_owned();
            let debouncer = start(root, move |payload| {
                let _ = sender.send(payload);
            })
            .unwrap();
            Self {
                dir,
                debouncer,
                payloads,
            }
        }

        fn write(&self, file: &str) {
            fs::write(self.dir.path().join(file), "new").unwrap();
        }

        /// Every payload up to the first one that `matches`: the OS may split one change into batches.
        fn until(&self, matches: impl Fn(&RepoChanged) -> bool) -> Vec<RepoChanged> {
            let deadline = Instant::now() + EVENT_TIMEOUT;
            let mut seen = Vec::new();
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                let payload = self.payloads.recv_timeout(left).unwrap();
                let found = matches(&payload);
                seen.push(payload);
                if found {
                    return seen;
                }
            }
        }

        fn until_path(&self, path: &str) -> Vec<RepoChanged> {
            self.until(|payload| payload.paths.iter().any(|p| p == path))
        }
    }

    #[test]
    fn the_watch_reports_an_edit_in_a_nested_dir() {
        let repo = Watched::new(&["src/deep/a.rs"]);
        repo.write("src/deep/a.rs");
        let seen = repo.until_path("src/deep/a.rs");
        assert!(seen.iter().all(|p| !p.all && !p.git));
        assert!(seen.iter().all(|p| Path::new(&p.root) == repo.dir.path()));
    }

    #[test]
    fn the_watch_reports_a_removed_file_as_structural() {
        let repo = Watched::new(&["src/a.rs"]);
        fs::remove_file(repo.dir.path().join("src/a.rs")).unwrap();
        repo.until(|p| p.structural && p.paths == ["src/a.rs"]);
    }

    #[test]
    fn the_watch_follows_a_dir_created_after_its_start() {
        let repo = Watched::new(&["a.rs"]);
        fs::create_dir_all(repo.dir.path().join("new/deep")).unwrap();
        repo.until(|p| p.structural);
        repo.write("new/deep/b.rs");
        repo.until_path("new/deep/b.rs");
    }

    #[test]
    fn the_watch_reports_the_target_of_a_link_created_after_its_start() {
        let repo = Watched::new(&[".ai/deep/a.md"]);
        if !link_inside(repo.dir.path(), ".ai/deep/a.md", "CLAUDE.md") {
            return;
        }
        repo.until_path("CLAUDE.md");
        repo.write(".ai/deep/a.md");
        repo.until_path(".ai/deep/a.md");
    }

    #[test]
    fn the_watch_reports_a_missing_link_target_when_it_appears() {
        let repo = Watched::new(&[".ai/other.md"]);
        let root = repo.dir.path();
        if !link_inside(root, ".ai/a.md", "CLAUDE.md")
            || !link_inside(root, ".gen/deep/b.md", "GEMINI.md")
        {
            return;
        }
        repo.until_path("GEMINI.md");
        repo.write(".ai/a.md");
        repo.until_path(".ai/a.md");
        fs::create_dir_all(root.join(".gen/deep")).unwrap();
        repo.until(|p| p.all);
        repo.write(".gen/deep/b.md");
        repo.until_path(".gen/deep/b.md");
    }

    #[test]
    fn the_watch_reports_a_hidden_file_that_an_instruction_file_imports() {
        let repo = Watched::new(&[".notes/a.md"]);
        fs::write(repo.dir.path().join("CLAUDE.md"), "@.notes/a.md").unwrap();
        repo.until_path("CLAUDE.md");
        repo.write(".notes/a.md");
        repo.until_path(".notes/a.md");
    }

    #[test]
    fn a_missing_link_target_out_of_the_repo_or_behind_a_link_is_ignored() {
        let dir = tempdir().unwrap();
        let d = dir.path();
        let outside = tempdir().unwrap();
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(outside.path(), d.join("ext"));
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(outside.path(), d.join("ext"));
        if linked.is_err()
            || !link_inside(d, "../gone.md", "CLAUDE.md")
            || !link_inside(d, "ext/gone.md", "GEMINI.md")
            || !link_file(&outside.path().join("gone.md"), &d.join("AGENTS.md"))
        {
            return;
        }
        assert!(Filter::new(d).extra_targets.is_empty());
    }

    #[test]
    fn the_watch_reports_a_commit() {
        let repo = Watched::new(&[".git/HEAD", ".git/refs/heads/main"]);
        repo.write(".git/refs/heads/main");
        let seen = repo.until(|p| p.git);
        assert!(seen.iter().all(|p| p.paths.is_empty()));
    }

    #[test]
    fn the_watch_does_not_report_skipped_files() {
        let repo = Watched::new(&["node_modules/x.js", ".git/config", "a.rs"]);
        repo.write("node_modules/x.js");
        repo.write(".git/config");
        // The events keep their order, so the last edit shows that the others were dropped.
        repo.write("a.rs");
        let seen = repo.until_path("a.rs");
        assert!(seen.iter().all(|p| p.paths == ["a.rs"] && !p.git));
    }

    #[test]
    fn dropping_the_debouncer_stops_the_worker() {
        let Watched {
            dir: _dir,
            debouncer,
            payloads,
        } = Watched::new(&["a.rs"]);
        drop(debouncer);
        assert_eq!(
            payloads.recv_timeout(EVENT_TIMEOUT).err(),
            Some(RecvTimeoutError::Disconnected)
        );
    }

    #[test]
    fn a_new_folder_marks_all_as_its_first_files_can_be_lost() {
        let (dir, filter) = filter_with_gitignore("");
        let source = dir.path().join("src");
        fs::create_dir(&source).unwrap();
        let batch = batch_of(&filter, EventKind::Create(CreateKind::Folder), &source);
        assert!(batch.all);
    }

    #[test]
    fn a_new_folder_below_git_refs_sets_git_and_gets_a_watch() {
        let (dir, filter) = filter_with_gitignore("");
        let refs = dir.path().join(".git/refs/heads/feature");
        fs::create_dir_all(&refs).unwrap();
        let batch = batch_of(&filter, EventKind::Create(CreateKind::Folder), &refs);
        assert!(batch.git && !batch.structural);
        assert_eq!(batch.created_dirs, std::slice::from_ref(&refs));
        assert_eq!(filter.dirs_below(&refs), [refs]);
    }

    #[test]
    fn a_tracked_file_in_a_skipped_or_hidden_folder_sets_git() {
        let dir = tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        for file in [".vscode/settings.json", "dist/app.js"] {
            fs::create_dir_all(d.join(file).parent().unwrap()).unwrap();
            fs::write(d.join(file), "1").unwrap();
        }
        commit_all(d, "y");
        let filter = Filter::new(d);
        for file in [".vscode/settings.json", "dist/app.js"] {
            assert_eq!(filter.classify(&d.join(file)), Some(Change::Git), "{file}");
        }
        for file in [
            "node_modules/x.js",
            ".ainspector/modules/a.json",
            ".idea/x.xml",
        ] {
            assert_eq!(filter.classify(&d.join(file)), None, "{file}");
        }
        let watched = filter.watched_dirs();
        assert!(watched.contains(&d.join(".vscode")) && watched.contains(&d.join("dist")));
    }

    #[test]
    fn a_missing_folder_does_not_fail_the_watch() {
        let repo = Watched::new(&["a.rs"]);
        let missing = repo.dir.path().join("missing");
        assert!(watch_paths(&repo.debouncer, &[missing], RecursiveMode::NonRecursive).is_ok());
    }

    /// The payloads of a watch of `root`; the watch stops when the debouncer drops.
    fn watch_at(root: &Path) -> (Arc<Mutex<RepoDebouncer>>, Receiver<RepoChanged>) {
        let (sender, payloads) = mpsc::channel();
        let debouncer = start(root.to_str().unwrap().to_owned(), move |payload| {
            let _ = sender.send(payload);
        })
        .unwrap();
        (debouncer, payloads)
    }

    #[test]
    fn the_watch_reports_a_commit_of_a_worktree_and_of_a_subfolder() {
        let dir = tempdir().unwrap();
        let main = dir.path().join("main");
        fs::create_dir_all(main.join("sub")).unwrap();
        if !committed_repo(&main) {
            return;
        }
        assert!(git_ok(&main, &["worktree", "add", "-q", "../linked"]));
        for root in [dir.path().join("linked"), main.join("sub")] {
            let (_debouncer, payloads) = watch_at(&root);
            assert!(git_ok(
                &root,
                &[
                    "-c",
                    "user.name=t",
                    "-c",
                    "user.email=t@t",
                    "commit",
                    "--allow-empty",
                    "-qm",
                    "y"
                ]
            ));
            let deadline = Instant::now() + EVENT_TIMEOUT;
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                if payloads.recv_timeout(left).unwrap().git {
                    break;
                }
            }
        }
    }

    #[test]
    fn a_repo_path_that_is_not_a_folder_is_an_error() {
        let dir = tempdir().unwrap();
        let missing = dir.path().join("missing").to_str().unwrap().to_owned();
        assert!(matches!(start(missing, |_| {}), Err(AppError::Invalid(_))));
    }
}
