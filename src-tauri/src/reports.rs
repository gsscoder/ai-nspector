//! Saved analysis reports: one store file per report, kept until the user deletes it. Every read,
//! write and delete holds one lock, so a write can neither mix with another one nor bring back a
//! deleted report.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::modules::find_project;
use crate::ops::run_blocking;
use crate::store::{self, StoreFile};

static REPORTS_LOCK: Mutex<()> = Mutex::new(());

/// Longest id `new_id` can give: three hex numbers and two dashes.
const MAX_ID_BYTES: usize = 58;

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ReportKind {
    Modules,
    Flow,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ModuleStatus {
    Done,
    NothingFound,
    Failed,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModuleReport {
    pub(crate) module_id: String,
    pub(crate) module_name: String,
    pub(crate) status: ModuleStatus,
    /// The answer; empty when the module failed.
    pub(crate) text: String,
    pub(crate) error: Option<String>,
    /// Every file of the module or the flow at the time of the run.
    pub(crate) paths: Vec<String>,
}

/// One analysis over the selected modules, or the review of one flow.
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub(crate) id: String,
    pub(crate) project_id: String,
    pub(crate) kind: ReportKind,
    pub(crate) analysis: String,
    pub(crate) model: String,
    /// RFC 3339, UTC.
    pub(crate) created_at: String,
    /// The user cancelled: `modules` holds the modules finished before.
    pub(crate) cancelled: bool,
    /// Seconds from the start of the run to the end.
    pub(crate) duration_secs: u64,
    /// Number of modules the run was asked to analyze.
    pub(crate) requested: u32,
    /// The project cache key at the start of the run.
    pub(crate) cache_key: String,
    pub(crate) modules: Vec<ModuleReport>,
    pub(crate) agent_prompt: Option<String>,
    pub(crate) agent_prompt_edited: bool,
    /// Computed on load; always stored as `false`.
    pub(crate) outdated: bool,
    /// Why the report could not be saved: it then lives in the UI only. Always stored as `None`.
    pub(crate) save_error: Option<String>,
}

/// The agent prompt of a report has its own file: a save that fails halfway leaves that file
/// changed, never the findings.
#[derive(Serialize, Deserialize)]
struct AgentPrompt {
    prompt: String,
    edited: bool,
}

#[derive(Serialize, Debug)]
pub struct ReportList {
    /// Newest first.
    reports: Vec<Report>,
    /// Ids of the report files that fail the hash check or do not parse.
    changed: Vec<String>,
}

fn lock() -> MutexGuard<'static, ()> {
    // The lock guards no data, so a panic elsewhere leaves nothing inconsistent.
    REPORTS_LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A new report id: the time, then the process and a counter, so two runs never share one.
pub(crate) fn new_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_nanos());
    format!(
        "{nanos:016x}-{:x}-{:x}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

/// Ids come from the frontend and from file names: only the characters of `new_id` pass, so an id
/// never leaves its folder.
fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_BYTES
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

/// The store name of the files of one report, without extension.
fn report_stem(project_id: &str, report_id: &str) -> Result<String, AppError> {
    if !is_id(report_id) {
        return Err(AppError::Invalid(format!("Not a report id: {report_id:?}")));
    }
    Ok(format!("{}/{report_id}", store::report_folder(project_id)))
}

/// The store name of one report file.
fn report_file(project_id: &str, report_id: &str) -> Result<String, AppError> {
    Ok(format!("{}.json", report_stem(project_id, report_id)?))
}

/// The store name of the agent prompt file of one report.
fn prompt_file(project_id: &str, report_id: &str) -> Result<String, AppError> {
    Ok(format!(
        "{}.prompt.json",
        report_stem(project_id, report_id)?
    ))
}

/// Puts the saved agent prompt into `report`; a missing or changed prompt file counts as none.
fn add_prompt(repo: &Path, report: &mut Report) -> Result<(), AppError> {
    let name = prompt_file(&report.project_id, &report.id)?;
    if let Some(text) = store::read_store_file(repo, &name)?
        && let Ok(saved) = serde_json::from_str::<AgentPrompt>(&text)
    {
        report.agent_prompt = Some(saved.prompt);
        report.agent_prompt_edited = saved.edited;
    }
    Ok(())
}

/// The report in the verified `text` of a report file, with its agent prompt; `None` when the
/// text does not parse.
fn parse_report(repo: &Path, text: &str) -> Result<Option<Report>, AppError> {
    let Ok(mut report) = serde_json::from_str::<Report>(text) else {
        return Ok(None);
    };
    add_prompt(repo, &mut report)?;
    Ok(Some(report))
}

fn write(repo: &Path, report: &Report) -> Result<(), AppError> {
    let name = report_file(&report.project_id, &report.id)?;
    let json = serde_json::to_string_pretty(report)
        .map_err(|e| AppError::Json("Cannot serialize the report".into(), e))?;
    store::write_store_files(repo, &[(&name, &json)])
}

/// Stores a finished run. A clean run, where every module report is `NothingFound` or there is
/// none, leaves no report. A failed save goes into `save_error`, so the findings are not lost with
/// it.
pub(crate) fn keep(repo: &Path, report: &mut Report) {
    if report
        .modules
        .iter()
        .all(|m| m.status == ModuleStatus::NothingFound)
    {
        return;
    }
    let _lock = lock();
    report.save_error = match write(repo, report) {
        Err(error) => Some(error.to_string()),
        // Without a credential store the written file is never read back.
        Ok(()) => (!store::store_available()).then(|| store::NO_STORE_HINT.to_string()),
    };
}

/// Reads one report while the caller holds the lock.
fn read(repo: &Path, project_id: &str, report_id: &str) -> Result<Report, AppError> {
    let name = report_file(project_id, report_id)?;
    let changed = || {
        AppError::Invalid(format!(
            "The report file was changed outside the app: {report_id}"
        ))
    };
    match store::check_store_file(repo, &name)? {
        StoreFile::Valid(text) => parse_report(repo, &text)?.ok_or_else(changed),
        StoreFile::Changed => Err(changed()),
        StoreFile::Missing => Err(AppError::Invalid(format!("Report not found: {report_id}"))),
    }
}

pub(crate) fn load(repo: &Path, project_id: &str, report_id: &str) -> Result<Report, AppError> {
    let _lock = lock();
    read(repo, project_id, report_id)
}

/// Reads and writes under one lock: a report deleted meanwhile is an error, never written again.
pub(crate) fn set_agent_prompt(
    repo: &Path,
    project_id: &str,
    report_id: &str,
    prompt: String,
    edited: bool,
) -> Result<(), AppError> {
    let _lock = lock();
    read(repo, project_id, report_id)?;
    let name = prompt_file(project_id, report_id)?;
    let json = serde_json::to_string_pretty(&AgentPrompt { prompt, edited })
        .map_err(|e| AppError::Json("Cannot serialize the agent prompt".into(), e))?;
    store::write_store_files(repo, &[(&name, &json)])
}

fn read_all(repo: &Path, project_id: &str) -> Result<ReportList, AppError> {
    let _lock = lock();
    let folder = store::report_folder(project_id);
    let mut list = ReportList {
        reports: Vec::new(),
        changed: Vec::new(),
    };
    for file in store::list_store_folder(repo, &folder)? {
        let Some(id) = file.strip_suffix(".json").filter(|id| is_id(id)) else {
            continue;
        };
        match store::check_store_file(repo, &format!("{folder}/{file}"))? {
            StoreFile::Valid(text) => match parse_report(repo, &text)? {
                Some(report) => list.reports.push(report),
                None => list.changed.push(id.to_string()),
            },
            StoreFile::Changed => list.changed.push(id.to_string()),
            StoreFile::Missing => {}
        }
    }
    list.reports
        .sort_by(|a, b| (&b.created_at, &b.id).cmp(&(&a.created_at, &a.id)));
    list.changed.sort_unstable();
    Ok(list)
}

/// The reports of the project, each marked outdated when the project changed since its run or is
/// no longer found.
fn list(repo: &Path, project_id: &str) -> Result<ReportList, AppError> {
    let mut list = read_all(repo, project_id)?;
    if !list.reports.is_empty() {
        let key = match find_project(repo, project_id) {
            Ok(project) => Some(store::cache_key(repo, &project)),
            Err(AppError::Invalid(_)) => None,
            Err(error) => return Err(error),
        };
        for report in &mut list.reports {
            report.outdated = key.as_ref() != Some(&report.cache_key);
        }
    }
    Ok(list)
}

/// Also removes a changed file.
fn delete(repo: &Path, project_id: &str, report_id: &str) -> Result<(), AppError> {
    let name = report_file(project_id, report_id)?;
    let prompt = prompt_file(project_id, report_id)?;
    let _lock = lock();
    store::delete_store_file(repo, &prompt)?;
    store::delete_store_file(repo, &name)
}

#[tauri::command]
pub async fn list_reports(repo_path: String, project_id: String) -> Result<ReportList, AppError> {
    run_blocking(move || list(Path::new(&repo_path), &project_id)).await
}

#[tauri::command]
pub async fn delete_report(
    repo_path: String,
    project_id: String,
    report_id: String,
) -> Result<(), AppError> {
    run_blocking(move || delete(Path::new(&repo_path), &project_id, &report_id)).await
}

/// Stores the prompt the user edited.
#[tauri::command]
pub async fn save_agent_prompt(
    repo_path: String,
    project_id: String,
    report_id: String,
    prompt: String,
) -> Result<(), AppError> {
    run_blocking(move || {
        set_agent_prompt(Path::new(&repo_path), &project_id, &report_id, prompt, true)
    })
    .await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::store::tests::symlink;
    use std::fs;
    use std::path::PathBuf;

    const PROJECT: &str = "package.json";
    const DAY_1: &str = "2026-12-01T10:00:00Z";
    const DAY_2: &str = "2026-12-02T10:00:00Z";

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(PROJECT), "{}").unwrap();
        fs::write(dir.path().join("a.ts"), "export const a = 1;").unwrap();
        dir
    }

    pub(crate) fn report(id: &str, created_at: &str) -> Report {
        Report {
            id: id.into(),
            project_id: PROJECT.into(),
            kind: ReportKind::Modules,
            analysis: "bugs".into(),
            model: "m".into(),
            created_at: created_at.into(),
            cancelled: false,
            duration_secs: 3,
            requested: 1,
            cache_key: "k".into(),
            modules: vec![ModuleReport {
                module_id: "a".into(),
                module_name: "A".into(),
                status: ModuleStatus::Done,
                text: "1. Finding".into(),
                error: None,
                paths: vec!["a.ts".into()],
            }],
            agent_prompt: None,
            agent_prompt_edited: false,
            outdated: false,
            save_error: None,
        }
    }

    fn keep_saved(repo: &Path, mut report: Report) {
        keep(repo, &mut report);
        assert_eq!(report.save_error, None);
    }

    fn path_of(repo: &Path, id: &str) -> PathBuf {
        store::store_dir(repo).join(report_file(PROJECT, id).unwrap())
    }

    fn ids(list: &ReportList) -> Vec<&str> {
        list.reports.iter().map(|r| r.id.as_str()).collect()
    }

    #[test]
    fn a_report_uses_the_camel_case_contract() {
        let json = serde_json::to_string(&report("a1", DAY_1)).unwrap();
        assert_eq!(
            json,
            r#"{"id":"a1","projectId":"package.json","kind":"modules","analysis":"bugs","model":"m","createdAt":"2026-12-01T10:00:00Z","cancelled":false,"durationSecs":3,"requested":1,"cacheKey":"k","modules":[{"moduleId":"a","moduleName":"A","status":"done","text":"1. Finding","error":null,"paths":["a.ts"]}],"agentPrompt":null,"agentPromptEdited":false,"outdated":false,"saveError":null}"#
        );
        assert_eq!(serde_json::to_value(ReportKind::Flow).unwrap(), "flow");
    }

    #[test]
    fn kept_reports_are_listed_newest_first_per_project() {
        let dir = repo();
        keep_saved(dir.path(), report("b1", DAY_1));
        keep_saved(dir.path(), report("a2", DAY_2));

        let listed = list(dir.path(), PROJECT).unwrap();

        assert_eq!(ids(&listed), ["a2", "b1"]);
        assert!(listed.changed.is_empty());
        assert!(list(dir.path(), "other").unwrap().reports.is_empty());
    }

    #[test]
    fn a_report_without_modules_is_not_stored() {
        let dir = repo();
        let mut empty = report("a1", DAY_1);
        empty.modules.clear();

        keep(dir.path(), &mut empty);

        assert!(!store::store_dir(dir.path()).exists());
    }

    #[test]
    fn a_clean_report_is_not_stored() {
        let dir = repo();
        let mut clean = report("a1", DAY_1);
        clean.modules[0].status = ModuleStatus::NothingFound;

        keep(dir.path(), &mut clean);

        assert_eq!(clean.save_error, None);
        assert!(!store::store_dir(dir.path()).exists());
    }

    #[test]
    fn a_report_with_a_clean_and_another_module_is_stored() {
        let dir = repo();
        for (id, other) in [("a1", ModuleStatus::Done), ("b2", ModuleStatus::Failed)] {
            let mut mixed = report(id, DAY_1);
            mixed.modules.extend(report(id, DAY_1).modules);
            mixed.modules[0].status = ModuleStatus::NothingFound;
            mixed.modules[1].status = other;

            keep_saved(dir.path(), mixed);

            assert_eq!(load(dir.path(), PROJECT, id).unwrap().modules.len(), 2);
        }
    }

    #[test]
    fn outdated_comes_from_the_current_cache_key_not_from_the_file() {
        let dir = repo();
        let project = find_project(dir.path(), PROJECT).unwrap();
        let mut current = report("a1", DAY_2);
        current.cache_key = store::cache_key(dir.path(), &project);
        current.outdated = true;
        keep_saved(dir.path(), current);
        keep_saved(dir.path(), report("a2", DAY_1));

        let listed = list(dir.path(), PROJECT).unwrap();

        let outdated: Vec<bool> = listed.reports.iter().map(|r| r.outdated).collect();
        assert_eq!(outdated, [false, true]);
    }

    #[test]
    fn edited_planted_and_unparsable_files_are_changed_and_can_be_deleted() {
        let dir = repo();
        keep_saved(dir.path(), report("a1", DAY_1));
        fs::write(path_of(dir.path(), "a1"), "edited").unwrap();
        fs::write(path_of(dir.path(), "b2"), "planted").unwrap();
        let name = report_file(PROJECT, "c3").unwrap();
        store::write_store_files(dir.path(), &[(&name, "{")]).unwrap();
        fs::create_dir(path_of(dir.path(), "d4")).unwrap();
        fs::write(path_of(dir.path(), "a1").with_file_name("no id.json"), "x").unwrap();

        let listed = list(dir.path(), PROJECT).unwrap();

        assert!(listed.reports.is_empty());
        assert_eq!(listed.changed, ["a1", "b2", "c3", "d4"]);
        let error = load(dir.path(), PROJECT, "a1").unwrap_err().to_string();
        assert!(error.contains("changed outside the app"), "{error}");
        for id in ["a1", "b2", "c3", "d4"] {
            delete(dir.path(), PROJECT, id).unwrap();
        }
        assert!(list(dir.path(), PROJECT).unwrap().changed.is_empty());
    }

    #[test]
    fn delete_removes_the_file_and_its_hash() {
        let dir = repo();
        keep_saved(dir.path(), report("a1", DAY_1));
        let written = fs::read_to_string(path_of(dir.path(), "a1")).unwrap();

        delete(dir.path(), PROJECT, "a1").unwrap();
        assert!(!path_of(dir.path(), "a1").exists());
        delete(dir.path(), PROJECT, "a1").unwrap();

        // The same text put back no longer counts as written by the app.
        fs::write(path_of(dir.path(), "a1"), written).unwrap();
        assert_eq!(list(dir.path(), PROJECT).unwrap().changed, ["a1"]);
    }

    #[test]
    fn an_id_that_is_no_report_id_is_rejected_by_every_access() {
        let dir = repo();
        let long = "a".repeat(MAX_ID_BYTES + 1);
        for id in [
            "", "..", "../a1", "a1/b2", "a1\\b2", "C:a", "a1.json", &long,
        ] {
            let results = [
                load(dir.path(), PROJECT, id).map(drop),
                delete(dir.path(), PROJECT, id),
                set_agent_prompt(dir.path(), PROJECT, id, "p".into(), true),
            ];
            for result in results {
                let error = result.unwrap_err().to_string();
                assert!(error.starts_with("Not a report id"), "{id}: {error}");
            }
        }
        assert!(is_id(&new_id()));
    }

    #[test]
    fn ids_are_unique_across_threads() {
        let threads: Vec<_> = (0..8)
            .map(|_| std::thread::spawn(|| (0..100).map(|_| new_id()).collect::<Vec<_>>()))
            .collect();
        let made: std::collections::HashSet<String> = threads
            .into_iter()
            .flat_map(|thread| thread.join().unwrap())
            .collect();
        assert_eq!(made.len(), 800);
    }

    #[test]
    fn a_saved_prompt_is_stored_and_a_deleted_report_does_not_come_back() {
        let dir = repo();
        keep_saved(dir.path(), report("a1", DAY_1));

        set_agent_prompt(dir.path(), PROJECT, "a1", "do it".into(), true).unwrap();
        let loaded = load(dir.path(), PROJECT, "a1").unwrap();
        assert_eq!(loaded.agent_prompt.as_deref(), Some("do it"));
        assert!(loaded.agent_prompt_edited);

        delete(dir.path(), PROJECT, "a1").unwrap();
        let error = set_agent_prompt(dir.path(), PROJECT, "a1", "late".into(), false)
            .unwrap_err()
            .to_string();
        assert_eq!(error, "Report not found: a1");
        assert!(!path_of(dir.path(), "a1").exists());
    }

    #[test]
    fn concurrent_prompt_writes_leave_a_valid_report() {
        let dir = repo();
        keep_saved(dir.path(), report("a1", DAY_1));

        std::thread::scope(|scope| {
            for i in 0..8 {
                let repo = dir.path();
                scope.spawn(move || {
                    set_agent_prompt(repo, PROJECT, "a1", format!("prompt {i}"), true).unwrap();
                });
            }
        });

        assert!(load(dir.path(), PROJECT, "a1").is_ok());
    }

    #[test]
    fn a_half_saved_prompt_leaves_the_findings_readable() {
        let dir = repo();
        keep_saved(dir.path(), report("a1", DAY_1));
        let written = fs::read(path_of(dir.path(), "a1")).unwrap();
        set_agent_prompt(dir.path(), PROJECT, "a1", "old".into(), true).unwrap();
        assert_eq!(fs::read(path_of(dir.path(), "a1")).unwrap(), written);

        // The state after a rename without its hash save: the file differs from the stored hash.
        let prompt = store::store_dir(dir.path()).join(prompt_file(PROJECT, "a1").unwrap());
        fs::write(&prompt, r#"{"prompt":"new","edited":true}"#).unwrap();
        let listed = list(dir.path(), PROJECT).unwrap();

        assert_eq!(ids(&listed), ["a1"]);
        assert!(listed.changed.is_empty());
        assert_eq!(listed.reports[0].agent_prompt, None);
        set_agent_prompt(dir.path(), PROJECT, "a1", "again".into(), true).unwrap();
        let loaded = load(dir.path(), PROJECT, "a1").unwrap();
        assert_eq!(loaded.agent_prompt.as_deref(), Some("again"));

        delete(dir.path(), PROJECT, "a1").unwrap();
        assert!(!prompt.exists());
    }

    #[test]
    fn reports_of_a_project_that_is_gone_are_listed_as_outdated() {
        let dir = repo();
        let project = find_project(dir.path(), PROJECT).unwrap();
        let mut current = report("a1", DAY_1);
        current.cache_key = store::cache_key(dir.path(), &project);
        keep_saved(dir.path(), current);
        fs::remove_file(dir.path().join(PROJECT)).unwrap();

        let listed = list(dir.path(), PROJECT).unwrap();

        assert_eq!(ids(&listed), ["a1"]);
        assert!(listed.reports[0].outdated);
    }

    #[test]
    fn a_failed_save_is_recorded_in_the_report() {
        let dir = repo();
        fs::write(store::store_dir(dir.path()), "in the way").unwrap();
        let mut unsaved = report("a1", DAY_1);

        keep(dir.path(), &mut unsaved);

        let error = unsaved.save_error.unwrap();
        assert!(error.contains("is not a folder"), "{error}");
        assert_eq!(unsaved.modules.len(), 1);
    }

    #[test]
    fn delete_removes_a_link_and_never_its_target() {
        let dir = repo();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("kept");
        fs::write(&target, "kept").unwrap();
        keep_saved(dir.path(), report("a1", DAY_1));
        if !symlink(&target, &path_of(dir.path(), "b2"))
            || !symlink(outside.path(), &path_of(dir.path(), "c3"))
        {
            return; // no symlink privilege
        }

        assert_eq!(list(dir.path(), PROJECT).unwrap().changed, ["b2", "c3"]);
        delete(dir.path(), PROJECT, "b2").unwrap();
        delete(dir.path(), PROJECT, "c3").unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "kept");
        assert!(list(dir.path(), PROJECT).unwrap().changed.is_empty());
    }

    #[test]
    fn a_linked_report_folder_is_neither_listed_nor_deleted_from() {
        let dir = repo();
        let outside = tempfile::tempdir().unwrap();
        let folder = store::store_dir(dir.path()).join(store::report_folder(PROJECT));
        fs::create_dir_all(folder.parent().unwrap()).unwrap();
        if !symlink(outside.path(), &folder) {
            return; // no symlink privilege
        }
        fs::write(outside.path().join("a1.json"), "kept").unwrap();

        assert!(list(dir.path(), PROJECT).unwrap().changed.is_empty());
        assert!(delete(dir.path(), PROJECT, "a1").is_err());
        assert!(outside.path().join("a1.json").exists());
    }
}
