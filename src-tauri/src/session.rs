//! What the app restores at the next start, stored as sections of `settings.json`: the UI state
//! (`SessionUi`, owned by the frontend, which saves it as it is) and the window geometry (`WindowState`,
//! owned by `window.rs`). Only finished tasks are kept; running tasks, dialogs, reports and visited lists are never part of it.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tab {
    Modules,
    Graph,
    Flows,
    Reports,
}

/// The content of the right sidebar.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pane {
    Overview,
    Changes,
    Tasks,
    /// Also stands for a pane name this version does not know.
    #[default]
    #[serde(other)]
    Analyses,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RightSidebar {
    pub open: bool,
    pub pane: Pane,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    /// Ids of the analysis categories the user collapsed in the Analyses pane.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub collapsed_analyses: Vec<String>,
}

impl Default for RightSidebar {
    fn default() -> Self {
        Self {
            open: true,
            pane: Pane::default(),
            width: None,
            collapsed_analyses: Vec::new(),
        }
    }
}

/// Where the user was inside one open repo.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoLocation {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab: Option<Tab>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow: Option<String>,
    /// The selected file of the agent context screen; set while that screen is open.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_file: Option<String>,
}

/// What a finished task shows in its card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TaskState {
    #[serde(rename_all = "camelCase")]
    Done {
        duration_secs: f64,
        summary: String,
    },
    Failed {
        error: String,
    },
    Cancelled {
        #[serde(skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskKind {
    Modules,
    Findings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskStats {
    pub files: u64,
    pub tokens: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskAnalysis {
    pub index: u32,
    pub total: u32,
    pub module_name: String,
}

/// A finished task of the Tasks pane. Ids and `started_at` (ms since the epoch) are whole numbers a
/// JS number holds exactly; the frontend owns every value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedTask {
    pub id: u64,
    pub title: String,
    pub repo_root: String,
    pub repo_name: String,
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub report_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<TaskKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_duration_secs: Option<f64>,
    pub started_at: u64,
    pub stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<TaskStats>,
    pub streamed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analysis: Option<TaskAnalysis>,
    pub state: TaskState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expanded: Option<bool>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionUi {
    pub open_repos: Vec<RepoLocation>,
    /// Path of the repo on screen; none for the start screen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_repo: Option<String>,
    pub settings_open: bool,
    pub right_sidebar: RightSidebar,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus_id: Option<String>,
    /// Finished tasks, newest first.
    pub tasks: Vec<PersistedTask>,
    /// Split layout of the diff view; unified when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub diff_split: bool,
    /// The repository list is hidden and only its icon rail shows.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sidebar_collapsed: bool,
}

impl SessionUi {
    /// Drops the repo at `path`, as the user removed it from the list.
    pub fn forget_repo(&mut self, path: &str) {
        self.open_repos.retain(|repo| repo.path != path);
        if self.active_repo.as_deref() == Some(path) {
            self.active_repo = None;
        }
    }

    /// Points the repo at `old` to the folder `new`.
    pub fn move_repo(&mut self, old: &str, new: &str) {
        for repo in self.open_repos.iter_mut().filter(|repo| repo.path == old) {
            repo.path = new.to_string();
        }
        if self.active_repo.as_deref() == Some(old) {
            self.active_repo = Some(new.to_string());
        }
    }
}

/// Position and size in physical pixels. For a window, the size is the inner one.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// The window geometry to restore. While `maximized`, `bounds` stay those of the normal window, so
/// that un-maximizing returns to them.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WindowState {
    pub bounds: Bounds,
    pub maximized: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn location(path: &str) -> RepoLocation {
        RepoLocation {
            path: path.into(),
            project_id: None,
            module_id: None,
            tab: None,
            file: None,
            flow: None,
            context_file: None,
        }
    }

    #[test]
    fn the_context_file_round_trips_and_an_old_session_has_none() {
        let text = r#"{"path":"/a","contextFile":"AGENTS.md"}"#;
        let saved: RepoLocation = serde_json::from_str(text).unwrap();
        assert_eq!(saved.context_file.as_deref(), Some("AGENTS.md"));
        assert_eq!(serde_json::to_string(&saved).unwrap(), text);
        let old: RepoLocation = serde_json::from_str(r#"{"path":"/a"}"#).unwrap();
        assert_eq!(old, location("/a"));
    }

    #[test]
    fn unknown_pane_is_analyses() {
        let sidebar: RightSidebar =
            serde_json::from_str(r#"{"open":true,"pane":"history","width":300}"#).unwrap();
        assert_eq!(
            sidebar,
            RightSidebar {
                open: true,
                pane: Pane::Analyses,
                width: Some(300),
                collapsed_analyses: Vec::new(),
            }
        );
        let text = serde_json::to_string(&sidebar).unwrap();
        assert_eq!(text, r#"{"open":true,"pane":"analyses","width":300}"#);
    }

    #[test]
    fn the_changes_pane_round_trips() {
        let sidebar: RightSidebar =
            serde_json::from_str(r#"{"open":false,"pane":"changes"}"#).unwrap();
        assert_eq!(sidebar.pane, Pane::Changes);
        assert_eq!(
            serde_json::to_string(&sidebar).unwrap(),
            r#"{"open":false,"pane":"changes"}"#
        );
    }

    #[test]
    fn the_analyses_pane_and_collapsed_categories_round_trip() {
        let text = r#"{"open":true,"pane":"analyses","collapsedAnalyses":["design","defects"]}"#;
        let sidebar: RightSidebar = serde_json::from_str(text).unwrap();
        assert_eq!(sidebar.pane, Pane::Analyses);
        assert_eq!(sidebar.collapsed_analyses, ["design", "defects"]);
        assert_eq!(serde_json::to_string(&sidebar).unwrap(), text);
    }

    #[test]
    fn a_saved_pane_is_kept() {
        let sidebar: RightSidebar = serde_json::from_str(r#"{"pane":"tasks"}"#).unwrap();
        assert_eq!(sidebar.pane, Pane::Tasks);
        assert!(sidebar.collapsed_analyses.is_empty());
    }

    #[test]
    fn session_uses_the_camel_case_contract_and_omits_unset_fields() {
        let ui = SessionUi {
            open_repos: vec![RepoLocation {
                project_id: Some("p".into()),
                tab: Some(Tab::Reports),
                ..location("/a")
            }],
            active_repo: Some("/a".into()),
            ..SessionUi::default()
        };
        let text = serde_json::to_string(&ui).unwrap();
        assert_eq!(
            text,
            r#"{"openRepos":[{"path":"/a","projectId":"p","tab":"reports"}],"activeRepo":"/a","settingsOpen":false,"rightSidebar":{"open":true,"pane":"analyses"},"tasks":[]}"#
        );
        assert_eq!(serde_json::from_str::<SessionUi>(&text).unwrap(), ui);
    }

    #[test]
    fn session_keeps_the_diff_split_choice_and_defaults_to_unified() {
        let ui: SessionUi = serde_json::from_str(r#"{"diffSplit":true}"#).unwrap();
        assert!(ui.diff_split);
        assert_eq!(
            serde_json::to_string(&ui)
                .unwrap()
                .matches("diffSplit")
                .count(),
            1
        );
        assert!(
            !serde_json::from_str::<SessionUi>(r#"{"settingsOpen":true}"#)
                .unwrap()
                .diff_split
        );
    }

    #[test]
    fn session_keeps_the_collapsed_sidebar_and_defaults_to_open() {
        let ui: SessionUi = serde_json::from_str(r#"{"sidebarCollapsed":true}"#).unwrap();
        assert!(ui.sidebar_collapsed);
        let text = serde_json::to_string(&ui).unwrap();
        assert!(text.contains(r#""sidebarCollapsed":true"#), "{text}");
        let old: SessionUi = serde_json::from_str(r#"{"settingsOpen":true}"#).unwrap();
        assert!(!old.sidebar_collapsed);
        let text = serde_json::to_string(&old).unwrap();
        assert!(!text.contains("sidebarCollapsed"), "{text}");
    }

    fn task(id: u64, state: TaskState) -> PersistedTask {
        PersistedTask {
            id,
            title: "t".into(),
            repo_root: "/a".into(),
            repo_name: "a".into(),
            key: "k".into(),
            project_id: None,
            module_id: None,
            report_id: None,
            kind: None,
            last_duration_secs: None,
            started_at: 1_700_000_000_000,
            stage: "s".into(),
            stats: None,
            streamed: String::new(),
            analysis: None,
            state,
            expanded: None,
        }
    }

    #[test]
    fn every_task_state_round_trips_in_camel_case() {
        let full = PersistedTask {
            project_id: Some("p".into()),
            module_id: Some("m".into()),
            report_id: Some("r".into()),
            kind: Some(TaskKind::Findings),
            last_duration_secs: Some(1.5),
            stats: Some(TaskStats {
                files: 3,
                tokens: 40,
            }),
            analysis: Some(TaskAnalysis {
                index: 1,
                total: 2,
                module_name: "core".into(),
            }),
            expanded: Some(true),
            ..task(
                7,
                TaskState::Done {
                    duration_secs: 2.25,
                    summary: "ok".into(),
                },
            )
        };
        let text = serde_json::to_string(&full).unwrap();
        assert_eq!(
            text,
            r#"{"id":7,"title":"t","repoRoot":"/a","repoName":"a","key":"k","projectId":"p","moduleId":"m","reportId":"r","kind":"findings","lastDurationSecs":1.5,"startedAt":1700000000000,"stage":"s","stats":{"files":3,"tokens":40},"streamed":"","analysis":{"index":1,"total":2,"moduleName":"core"},"state":{"kind":"done","durationSecs":2.25,"summary":"ok"},"expanded":true}"#
        );
        assert_eq!(serde_json::from_str::<PersistedTask>(&text).unwrap(), full);

        let failed = task(
            8,
            TaskState::Failed {
                error: "boom".into(),
            },
        );
        let text = serde_json::to_string(&failed).unwrap();
        assert!(
            text.contains(r#""state":{"kind":"failed","error":"boom"}"#),
            "{text}"
        );
        assert_eq!(
            serde_json::from_str::<PersistedTask>(&text).unwrap(),
            failed
        );

        for summary in [None, Some("half".to_string())] {
            let cancelled = task(9, TaskState::Cancelled { summary });
            let text = serde_json::to_string(&cancelled).unwrap();
            assert!(text.contains(r#""kind":"cancelled""#), "{text}");
            assert_eq!(
                serde_json::from_str::<PersistedTask>(&text).unwrap(),
                cancelled
            );
        }
    }

    #[test]
    fn forget_repo_drops_it_and_the_active_mark() {
        let mut ui = SessionUi {
            open_repos: vec![location("/a"), location("/b")],
            active_repo: Some("/a".into()),
            ..SessionUi::default()
        };
        ui.forget_repo("/a");
        assert_eq!(ui.open_repos, vec![location("/b")]);
        assert_eq!(ui.active_repo, None);
    }

    #[test]
    fn move_repo_renames_the_location_and_the_active_mark() {
        let mut ui = SessionUi {
            open_repos: vec![location("/a"), location("/b")],
            active_repo: Some("/a".into()),
            ..SessionUi::default()
        };
        ui.move_repo("/a", "/c");
        assert_eq!(ui.open_repos, vec![location("/c"), location("/b")]);
        assert_eq!(ui.active_repo.as_deref(), Some("/c"));
    }
}
