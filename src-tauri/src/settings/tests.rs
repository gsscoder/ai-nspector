use super::*;

#[test]
fn optional_config_leaves_out_only_an_unusable_configuration() {
    let config = require_complete(
        Provider::Openai,
        LlmSettings {
            base_url: "http://localhost:11434/v1".into(),
            model: "m".into(),
            effort: Effort::default(),
        },
        String::new(),
    );
    assert!(matches!(optional_config(config), Ok(Some(c)) if c.model == "m"));
    let unset = Err(AppError::Invalid("Set the base URL in Settings.".into()));
    assert!(matches!(optional_config(unset), Ok(None)));
    let broken = Err(AppError::Io(
        "Cannot read the settings".into(),
        io::ErrorKind::PermissionDenied.into(),
    ));
    assert!(matches!(optional_config(broken), Err(AppError::Io(..))));
}

fn settings(base_url: &str, model: &str) -> LlmSettings {
    LlmSettings {
        base_url: base_url.into(),
        model: model.into(),
        effort: Effort::High,
    }
}

fn draft(name: &str, provider: Provider, base_url: &str) -> ConfigDraft {
    ConfigDraft {
        name: name.into(),
        provider,
        settings: settings(base_url, "m"),
    }
}

/// "Local" (id 1, OpenAI-compatible) and "Work" (id 2, Azure); "Local" has both roles.
fn two_configs() -> SettingsFile {
    let mut file = SettingsFile::default();
    file.save(
        None,
        draft("Local", Provider::Openai, "http://localhost:11434/v1"),
    )
    .unwrap();
    file.save(None, draft("Work", Provider::Azure, "my-resource"))
        .unwrap();
    file
}

fn invalid_text(error: AppError) -> String {
    assert!(matches!(error, AppError::Invalid(_)), "{error}");
    error.to_string()
}

/// Reads a settings file with the content `text`.
fn load(text: &str) -> SettingsFile {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    fs::write(&path, text).unwrap();
    read_settings(&path).unwrap()
}

#[test]
fn normalized_trims_and_strips_trailing_slash() {
    let result = settings("  https://api.openai.com/v1/ ", " gpt-4o \n").normalized();
    assert_eq!(result, settings("https://api.openai.com/v1", "gpt-4o"));
}

#[test]
fn missing_file_gives_empty_settings() {
    let dir = tempfile::tempdir().unwrap();
    let result = read_settings(&dir.path().join(SETTINGS_FILE)).unwrap();
    assert_eq!(result, SettingsFile::default());
}

#[test]
fn write_then_read_keeps_two_configs_and_the_roles() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nested").join(SETTINGS_FILE);
    write_settings(&path, &two_configs()).unwrap();

    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains(r#""core": 1"#), "{text}");
    assert!(text.contains(r#""helper": 1"#), "{text}");
    assert!(text.contains(r#""name": "Local""#), "{text}");
    assert!(text.contains("\"baseUrl\""), "{text}");
    assert!(!text.to_lowercase().contains("key"), "{text}");
    assert_eq!(read_settings(&path).unwrap(), two_configs());
}

#[test]
fn invalid_file_names_the_path() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    fs::write(&path, "not json").unwrap();
    let error = read_settings(&path).unwrap_err().to_string();
    assert!(error.contains(SETTINGS_FILE), "{error}");
}

fn repo(path: &str, name: Option<&str>) -> RepoEntry {
    RepoEntry {
        path: path.into(),
        name: name.map(Into::into),
        icon: None,
        color: None,
        identity: None,
        category: None,
        position: None,
    }
}

#[test]
fn registering_a_repo_twice_keeps_one_entry() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app-data").join(SETTINGS_FILE);
    register_repo(&path, "/a", None, true).unwrap();
    register_repo(&path, "/b", None, true).unwrap();
    register_repo(&path, "/a", None, true).unwrap();
    assert_eq!(
        read_settings(&path).unwrap().repos,
        vec![repo("/a", None), repo("/b", None)]
    );
}

#[test]
fn update_repo_sets_and_clears_the_style() {
    let mut file = SettingsFile::default();
    file.register("/a", None);
    file.update_repo(RepoEntry {
        icon: Some("Box".into()),
        color: Some("red".into()),
        ..repo("/a", Some("Mine"))
    })
    .unwrap();
    let text = serde_json::to_string(&file.repos).unwrap();
    assert_eq!(
        text,
        r#"[{"path":"/a","name":"Mine","icon":"Box","color":"red"}]"#
    );
    file.update_repo(repo("/a", None)).unwrap();
    let text = serde_json::to_string(&file.repos).unwrap();
    assert_eq!(text, r#"[{"path":"/a"}]"#);
}

#[test]
fn update_repo_refuses_an_unknown_path() {
    let mut file = SettingsFile::default();
    file.register("/a", None);
    let error = file.update_repo(repo("/other", Some("x"))).unwrap_err();
    assert!(invalid_text(error).contains("not registered"));
    assert_eq!(file.repos, vec![repo("/a", None)]);
}

#[test]
fn saving_a_config_keeps_the_sidebar_width_and_the_repos() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    let mut file = SettingsFile {
        sidebar_width: Some(300),
        ..SettingsFile::default()
    };
    file.register("/a", None);
    write_settings(&path, &file).unwrap();

    let mut loaded = read_settings(&path).unwrap();
    loaded
        .save(None, draft("Local", Provider::Openai, "http://x"))
        .unwrap();
    write_settings(&path, &loaded).unwrap();

    let result = read_settings(&path).unwrap();
    assert_eq!(result.sidebar_width, Some(300));
    assert_eq!(result.repos, vec![repo("/a", None)]);
    assert_eq!(result.configs.len(), 1);
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains(r#""sidebarWidth": 300"#), "{text}");
}

use crate::session::tests::{location, task};
use crate::session::{Bounds, Pane, PersistedTask, RightSidebar, TaskState};

fn session() -> SessionUi {
    SessionUi {
        open_repos: vec![location("/a"), location("/b")],
        active_repo: Some("/a".into()),
        settings_open: true,
        right_sidebar: RightSidebar {
            open: true,
            pane: Pane::Analyses,
            width: Some(320),
            collapsed_analyses: vec!["design".into()],
        },
        focus_id: Some("f".into()),
        tasks: vec![finished_task(1)],
        diff_split: true,
        sidebar_collapsed: true,
    }
}

fn finished_task(id: u64) -> PersistedTask {
    let failed = TaskState::Failed { error: "e".into() };
    PersistedTask {
        expanded: Some(true),
        ..task(id, failed)
    }
}

#[test]
fn clamp_session_keeps_the_newest_tasks_and_the_width_range() {
    let mut ui = SessionUi {
        tasks: (0..150).map(finished_task).collect(),
        ..session()
    };
    ui.right_sidebar.width = Some(MAX_SIDEBAR_WIDTH + 100);
    clamp_session(&mut ui);
    assert_eq!(ui.tasks.len(), MAX_SESSION_TASKS);
    assert_eq!(ui.tasks.first().map(|task| task.id), Some(0));
    assert_eq!(ui.tasks.last().map(|task| task.id), Some(99));
    assert_eq!(ui.right_sidebar.width, Some(MAX_SIDEBAR_WIDTH));
}

#[test]
fn a_malformed_task_resets_the_session_but_not_the_configs() {
    let file = load(
        r#"{"roles":{"core":1,"helper":1},"configs":[{"id":1,"name":"n","provider":"openai","baseUrl":"http://x","model":"m"}],
            "session":{"activeRepo":"/a","tasks":[{"id":"x","state":{"kind":"bogus"}}]}}"#,
    );
    assert_eq!(file.session, SessionUi::default());
    assert_eq!(file.configs.len(), 1);
}

fn window_state() -> WindowState {
    WindowState {
        bounds: Bounds {
            x: 10,
            y: 20,
            width: 800,
            height: 600,
        },
        maximized: false,
    }
}

#[test]
fn session_and_window_round_trip_and_survive_a_config_save() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    let file = SettingsFile {
        session: session(),
        window: Some(window_state()),
        ..SettingsFile::default()
    };
    write_settings(&path, &file).unwrap();

    let mut loaded = read_settings(&path).unwrap();
    assert_eq!(loaded, file);
    loaded
        .save(None, draft("Local", Provider::Openai, "http://x"))
        .unwrap();
    write_settings(&path, &loaded).unwrap();
    let result = read_settings(&path).unwrap();
    assert_eq!(result.session, session());
    assert_eq!(result.window, Some(window_state()));
    assert_eq!(result.configs.len(), 1);
}

#[test]
fn a_malformed_session_or_window_still_loads_the_configs() {
    let file = load(
        r#"{"roles":{"core":1,"helper":1},"sidebarWidth":300,"configs":[{"id":1,"name":"n","provider":"openai","baseUrl":"http://x","model":"m"}],
            "session":{"openRepos":"nope"},"window":[1,2]}"#,
    );
    assert_eq!(file.session, SessionUi::default());
    assert_eq!(file.window, None);
    assert_eq!(file.configs.len(), 1);
    assert_eq!(file.sidebar_width, Some(300));
}

#[test]
fn an_unknown_pane_loads_as_analyses() {
    let session = load(
            r#"{"session":{"activeRepo":"/a","rightSidebar":{"open":true,"pane":"history","width":300}}}"#,
        )
        .session;
    assert_eq!(session.active_repo.as_deref(), Some("/a"));
    assert!(session.right_sidebar.open);
    assert_eq!(session.right_sidebar.pane, Pane::Analyses);
    assert_eq!(session.right_sidebar.width, Some(300));
}

#[test]
fn write_leaves_no_temp_file_and_replaces_an_existing_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    write_settings(&path, &two_configs()).unwrap();
    write_settings(&path, &SettingsFile::default()).unwrap();
    assert_eq!(read_settings(&path).unwrap(), SettingsFile::default());
    let names: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(names, [SETTINGS_FILE]);
}

#[test]
fn remove_repo_forgets_the_entry_and_its_session_location() {
    let mut file = SettingsFile {
        session: session(),
        ..SettingsFile::default()
    };
    file.register("/a", None);
    file.register("/b", None);
    file.remove_repo("/a");
    assert_eq!(file.repos, vec![repo("/b", None)]);
    assert_eq!(file.session.open_repos, vec![location("/b")]);
    assert_eq!(file.session.active_repo, None);
    file.remove_repo("/unknown");
    assert_eq!(file.repos.len(), 1);
}

#[test]
fn register_fills_a_missing_identity_once() {
    let mut file = SettingsFile::default();
    assert!(file.register("/a", None));
    assert!(!file.register("/a", None));
    assert!(file.register("/a", Some("r1".into())));
    assert!(!file.register("/a", Some("r2".into())));
    assert_eq!(file.repos[0].identity.as_deref(), Some("r1"));
}

#[test]
fn update_repo_keeps_the_identity() {
    let mut file = SettingsFile::default();
    file.register("/a", Some("r1".into()));
    file.update_repo(repo("/a", Some("Mine"))).unwrap();
    assert_eq!(file.repos[0].name.as_deref(), Some("Mine"));
    assert_eq!(file.repos[0].identity.as_deref(), Some("r1"));
}

#[test]
fn relocate_moves_the_style_and_the_session_location() {
    let mut file = SettingsFile {
        session: session(),
        ..SettingsFile::default()
    };
    file.register("/a", Some("r1".into()));
    file.update_repo(RepoEntry {
        icon: Some("Box".into()),
        ..repo("/a", Some("Mine"))
    })
    .unwrap();
    let moved = file.relocate_repo("/a", "/c", Some("r1".into())).unwrap();
    assert_eq!(moved.path, "/c");
    assert_eq!(moved.name.as_deref(), Some("Mine"));
    assert_eq!(moved.icon.as_deref(), Some("Box"));
    assert_eq!(file.repos.len(), 1);
    assert_eq!(
        file.session.open_repos,
        vec![location("/c"), location("/b")]
    );
    assert_eq!(file.session.active_repo.as_deref(), Some("/c"));
}

#[test]
fn relocate_refuses_another_repo_and_changes_nothing() {
    let mut file = SettingsFile {
        session: session(),
        ..SettingsFile::default()
    };
    file.register("/a", Some("r1".into()));
    file.register("/b", None);
    let before = serde_json::to_string(&file).unwrap();

    let other = file
        .relocate_repo("/a", "/c", Some("r2".into()))
        .unwrap_err();
    assert!(invalid_text(other).contains("not the same repository"));
    let no_git = file.relocate_repo("/a", "/c", None).unwrap_err();
    assert!(invalid_text(no_git).contains("not the same repository"));
    let taken = file
        .relocate_repo("/a", "/b", Some("r1".into()))
        .unwrap_err();
    assert!(invalid_text(taken).contains("already in the list"));
    let unknown = file
        .relocate_repo("/x", "/c", Some("r1".into()))
        .unwrap_err();
    assert!(invalid_text(unknown).contains("not registered"));
    assert_eq!(serde_json::to_string(&file).unwrap(), before);
}

#[test]
fn relocate_without_a_stored_identity_takes_the_new_one() {
    let mut file = SettingsFile::default();
    file.register("/a", None);
    let moved = file.relocate_repo("/a", "/c", Some("r1".into())).unwrap();
    assert_eq!(moved.identity.as_deref(), Some("r1"));
}

#[test]
fn repo_view_flags_a_missing_folder_and_hides_the_identity() {
    let dir = tempfile::tempdir().unwrap();
    let here = dir.path().to_string_lossy().into_owned();
    let present = RepoView::from(&RepoEntry {
        identity: Some("r1".into()),
        ..repo(&here, None)
    });
    assert!(!present.missing);
    assert!(!serde_json::to_string(&present).unwrap().contains("r1"));
    let gone = RepoView::from(&repo(&format!("{here}/gone"), None));
    assert!(gone.missing);
    assert!(
        serde_json::to_string(&gone)
            .unwrap()
            .contains(r#""missing":true"#)
    );
}

#[test]
fn config_without_effort_loads_as_high() {
    let config = load(
            r#"{"roles":{"core":1,"helper":1},"configs":[{"id":1,"name":"n","provider":"openai","baseUrl":"http://x","model":"m"}]}"#,
        )
            .into_role_config(ModelRole::Core)
            .unwrap();
    assert_eq!(config.provider, Provider::Openai);
    assert_eq!(config.settings.effort, Effort::High);
}

#[test]
fn effort_is_saved_as_a_lowercase_string() {
    let xhigh = LlmSettings {
        effort: Effort::Xhigh,
        ..settings("http://x", "m")
    };
    let text = serde_json::to_string(&xhigh).unwrap();
    assert!(text.contains(r#""effort":"xhigh""#), "{text}");
}

#[test]
fn save_trims_the_name_and_keeps_the_roles() {
    let mut file = two_configs();
    let id = file
        .save(Some(1), draft("  Home  ", Provider::Openai, "http://x"))
        .unwrap();
    assert_eq!(id, 1);
    assert_eq!(file.roles.role_of(1), Some(ModelRole::Core));
    assert_eq!(file.configs[0].name, "Home");
    assert_eq!(file.configs[0].settings.base_url, "http://x");
    assert_eq!(file.configs.len(), 2);
}

#[test]
fn new_id_is_one_above_the_highest_and_one_for_an_empty_list() {
    let mut file = SettingsFile::default();
    assert_eq!(
        file.save(None, draft("a", Provider::Openai, "")).unwrap(),
        1
    );
    assert_eq!(
        file.save(None, draft("b", Provider::Openai, "")).unwrap(),
        2
    );
    file.set_role(ModelRole::Core, 2).unwrap();
    file.set_role(ModelRole::Helper, 2).unwrap();
    file.remove(1).unwrap();
    assert_eq!(
        file.save(None, draft("c", Provider::Openai, "")).unwrap(),
        3
    );
    file.remove(2).unwrap_err();
    file.remove(3).unwrap();
    file.remove(2).unwrap();
    assert_eq!(
        file.save(None, draft("d", Provider::Openai, "")).unwrap(),
        1
    );
}

#[test]
fn save_refuses_an_empty_name() {
    let error = SettingsFile::default()
        .save(None, draft("  ", Provider::Openai, ""))
        .unwrap_err();
    assert!(invalid_text(error).contains("Set a name"));
}

#[test]
fn save_refuses_a_duplicate_name_ignoring_case() {
    let mut file = two_configs();
    let new = file
        .save(None, draft(" local ", Provider::Openai, ""))
        .unwrap_err();
    assert_eq!(
        invalid_text(new),
        r#"A configuration named "local" already exists."#
    );
    let rename = file
        .save(Some(2), draft("LOCAL", Provider::Azure, "my-resource"))
        .unwrap_err();
    assert!(invalid_text(rename).contains("already exists"));
    assert!(
        file.save(Some(1), draft("LOCAL", Provider::Openai, ""))
            .is_ok()
    );
    assert_eq!(file.configs[0].name, "LOCAL");
}

#[test]
fn save_refuses_a_provider_change() {
    let mut file = two_configs();
    let error = file
        .save(Some(1), draft("Local", Provider::Anthropic, ""))
        .unwrap_err();
    assert!(invalid_text(error).contains("provider"));
    assert_eq!(file.configs[0].provider, Provider::Openai);
}

#[test]
fn save_and_remove_refuse_an_unknown_id() {
    let mut file = two_configs();
    let save = file
        .save(Some(9), draft("Other", Provider::Openai, ""))
        .unwrap_err();
    assert!(invalid_text(save).contains("no longer exists"));
    let remove = file.remove(9).unwrap_err();
    assert!(invalid_text(remove).contains("no longer exists"));
    assert_eq!(file, two_configs());
}

/// Clones `id` and returns the name of the copy.
fn clone_of(file: &mut SettingsFile, id: u32) -> String {
    let new_id = file.clone_config(id).unwrap();
    file.configs[file.index_of(new_id).unwrap()].name.clone()
}

#[test]
fn clone_names_count_up_and_fill_a_gap() {
    let mut file = two_configs();
    assert_eq!(clone_of(&mut file, 2), "Work (1)");
    assert_eq!(clone_of(&mut file, 2), "Work (2)");
    assert_eq!(clone_of(&mut file, 3), "Work (3)");
    file.remove(3).unwrap();
    assert_eq!(clone_of(&mut file, 4), "Work (1)");
}

#[test]
fn clone_name_ignores_case_and_strips_only_a_final_number() {
    let mut file = two_configs();
    file.save(None, draft("WORK (1)", Provider::Openai, ""))
        .unwrap();
    assert_eq!(clone_of(&mut file, 2), "Work (2)");
    for (name, expected) in [
        ("A (x)", "A (x) (1)"),
        ("B ()", "B () (1)"),
        ("C(2)", "C(2) (1)"),
        ("D (2) e", "D (2) e (1)"),
        ("E (2) (7)", "E (2) (1)"),
    ] {
        let id = file.save(None, draft(name, Provider::Openai, "")).unwrap();
        assert_eq!(clone_of(&mut file, id), expected, "{name}");
    }
}

#[test]
fn clone_copies_the_fields_to_the_end_and_keeps_the_roles() {
    let mut file = two_configs();
    file.configs[1].settings.effort = Effort::Max;
    let roles = file.roles;
    assert_eq!(file.clone_config(2).unwrap(), 3);
    let expected = NamedConfig {
        id: 3,
        name: "Work (1)".into(),
        provider: Provider::Azure,
        settings: LlmSettings {
            effort: Effort::Max,
            ..settings("my-resource", "m")
        },
    };
    assert_eq!(file.configs.last(), Some(&expected));
    assert_eq!(file.roles, roles);
}

#[test]
fn clone_refuses_an_unknown_id() {
    let mut file = two_configs();
    let error = file.clone_config(9).unwrap_err();
    assert!(invalid_text(error).contains("no longer exists"));
    assert_eq!(file, two_configs());
}

#[test]
fn the_first_save_gives_both_roles_and_later_saves_change_none() {
    let mut file = SettingsFile::default();
    file.save(None, draft("a", Provider::Openai, "")).unwrap();
    let roles = ModelRoles {
        core: Some(1),
        helper: Some(1),
    };
    assert_eq!(file.roles, roles);
    file.save(None, draft("b", Provider::Openai, "")).unwrap();
    file.save(Some(2), draft("c", Provider::Openai, ""))
        .unwrap();
    assert_eq!(file.roles, roles);
}

#[test]
fn a_save_fills_only_the_empty_role() {
    let mut file = two_configs();
    file.roles.helper = None;
    file.save(Some(2), draft("Work", Provider::Azure, "my-resource"))
        .unwrap();
    assert_eq!(file.roles.core, Some(1));
    assert_eq!(file.roles.helper, Some(2));
}

#[test]
fn set_role_changes_one_role_and_refuses_an_unknown_id() {
    let mut file = two_configs();
    file.set_role(ModelRole::Helper, 2).unwrap();
    assert_eq!(file.roles.core, Some(1));
    assert_eq!(file.roles.helper, Some(2));
    let before = serde_json::to_string(&file).unwrap();
    let error = file.set_role(ModelRole::Core, 9).unwrap_err();
    assert!(invalid_text(error).contains("no longer exists"));
    assert_eq!(serde_json::to_string(&file).unwrap(), before);
}

#[test]
fn remove_refuses_a_configuration_a_role_uses() {
    let mut file = two_configs();
    file.set_role(ModelRole::Helper, 2).unwrap();
    let core = file.remove(1).unwrap_err();
    assert!(invalid_text(core).contains("Used as Core model"));
    let helper = file.remove(2).unwrap_err();
    assert!(invalid_text(helper).contains("Used as Helper model"));
    assert_eq!(file.configs.len(), 2);
}

#[test]
fn remove_keeps_the_roles_of_an_unused_configuration() {
    let mut file = two_configs();
    file.remove(2).unwrap();
    assert_eq!(file.configs.len(), 1);
    assert_eq!(file.configs[0].id, 1);
    assert_eq!(file.roles.core, Some(1));
    assert_eq!(file.roles.helper, Some(1));
}

#[test]
fn removing_the_last_configuration_clears_the_roles() {
    let mut file = two_configs();
    file.remove(2).unwrap();
    file.remove(1).unwrap();
    assert!(file.configs.is_empty());
    assert_eq!(file.roles, ModelRoles::default());
}

#[test]
fn stored_base_url_is_found_by_id() {
    let file = two_configs();
    assert_eq!(file.base_url_of(Some(2)), "my-resource");
    assert_eq!(file.base_url_of(Some(9)), "");
    assert_eq!(file.base_url_of(None), "");
}

#[test]
fn loading_an_empty_role_names_the_role() {
    let file = || SettingsFile {
        roles: ModelRoles::default(),
        ..two_configs()
    };
    let core = file().into_role_config(ModelRole::Core).unwrap_err();
    assert!(invalid_text(core).contains("Select the Core configuration"));
    let helper = file().into_role_config(ModelRole::Helper).unwrap_err();
    assert!(invalid_text(helper).contains("Select the Helper configuration"));
}

#[test]
fn a_role_loads_its_own_configuration_and_a_missing_one_is_an_error() {
    let mut file = two_configs();
    file.set_role(ModelRole::Helper, 2).unwrap();
    assert_eq!(file.roles.role_of(2), Some(ModelRole::Helper));
    let helper = file.into_role_config(ModelRole::Helper).unwrap();
    assert_eq!(helper.id, 2);
    let stale = SettingsFile {
        roles: ModelRoles {
            core: Some(9),
            helper: None,
        },
        ..two_configs()
    };
    let error = stale.into_role_config(ModelRole::Core).unwrap_err();
    assert!(invalid_text(error).contains("no longer exists"));
    assert_eq!(two_configs().into_config(1).unwrap().name, "Local");
}

#[test]
fn roles_serialize_as_ids_or_null_and_survive_a_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    let mut file = two_configs();
    file.set_role(ModelRole::Helper, 2).unwrap();
    write_settings(&path, &file).unwrap();
    assert_eq!(read_settings(&path).unwrap().roles, file.roles);
    let text = serde_json::to_string(&file.roles).unwrap();
    assert_eq!(text, r#"{"core":1,"helper":2}"#);
    let empty = serde_json::to_string(&ModelRoles::default()).unwrap();
    assert_eq!(empty, r#"{"core":null,"helper":null}"#);
    assert_eq!(
        serde_json::to_string(&ModelRole::Helper).unwrap(),
        r#""helper""#
    );
}

#[test]
fn config_requires_base_url_then_model() {
    let no_url = require_complete(Provider::Openai, settings("", "m"), String::new())
        .err()
        .unwrap();
    assert!(no_url.to_string().contains("base URL"));
    let no_model = require_complete(Provider::Openai, settings("http://x", ""), String::new())
        .err()
        .unwrap();
    assert!(no_model.to_string().contains("model"));
}

#[test]
fn config_accepts_an_empty_key() {
    let config = require_complete(Provider::Openai, settings("http://x", "m"), String::new())
        .ok()
        .unwrap();
    assert_eq!(config.api_key, "");
}

#[test]
fn azure_config_requires_a_key_and_names_the_deployment() {
    let azure = |model: &str, api_key: &str| {
        require_complete(
            Provider::Azure,
            settings("my-resource", model),
            api_key.into(),
        )
    };
    let no_key = azure("dep", "").err().unwrap();
    assert!(no_key.to_string().contains("API key"));
    let no_deployment = azure("", "k").err().unwrap();
    assert!(no_deployment.to_string().contains("deployment name"));
    let config = azure("dep", "k").ok().unwrap();
    assert_eq!(config.provider, Provider::Azure);
}

#[test]
fn azure_base_url_is_built_from_the_resource_name() {
    let azure =
        |resource: &str| require_complete(Provider::Azure, settings(resource, "dep"), "k".into());
    let config = azure("my-res1").ok().unwrap();
    assert_eq!(
        config.base_url,
        "https://my-res1.openai.azure.com/openai/v1"
    );
    let longest = "a".repeat(63);
    assert!(azure(&longest).is_ok());
    let empty = azure("").err().unwrap();
    assert!(empty.to_string().contains("resource name"));
    for bad in [
        "https://r.openai.azure.com",
        "evil.com/x",
        "a b",
        "-r",
        "r-",
        "r.example",
        &"a".repeat(64),
    ] {
        let error = azure(bad).err().unwrap();
        assert!(matches!(error, AppError::Invalid(_)), "{bad}: {error}");
    }
}

#[test]
fn save_refuses_an_azure_base_url_that_is_not_a_resource_name() {
    assert!(validate_base_url(Provider::Azure, &settings("my-res1", "dep")).is_ok());
    let error = validate_base_url(
        Provider::Azure,
        &settings("https://r.openai.azure.com", "dep"),
    )
    .err()
    .unwrap();
    assert!(matches!(error, AppError::Invalid(_)), "{error}");
    assert!(
        validate_base_url(
            Provider::Openai,
            &settings("https://api.openai.com/v1", "m")
        )
        .is_ok()
    );
}

fn anthropic(base_url: &str, model: &str) -> LlmSettings {
    LlmSettings {
        effort: Effort::Max,
        ..settings(base_url, model)
    }
}

#[test]
fn anthropic_config_always_uses_the_anthropic_base_url() {
    for stored in ["", "http://other/v1"] {
        let config = require_complete(Provider::Anthropic, anthropic(stored, "claude"), "k".into())
            .ok()
            .unwrap();
        assert_eq!(config.base_url, ANTHROPIC_BASE_URL, "{stored}");
        assert_eq!(config.effort, Effort::Max);
    }
}

#[test]
fn anthropic_config_requires_a_model_and_a_key() {
    let no_model = require_complete(Provider::Anthropic, anthropic("", ""), "k".into())
        .err()
        .unwrap();
    assert!(no_model.to_string().contains("model name"));
    let no_key = require_complete(Provider::Anthropic, anthropic("", "claude"), String::new())
        .err()
        .unwrap();
    assert!(no_key.to_string().contains("API key"));
}

#[test]
fn each_config_has_its_own_key_entry() {
    assert_eq!(key_user(1), "llm-key-1");
    assert_eq!(key_user(42), "llm-key-42");
}

#[test]
fn a_new_origin_of_the_same_provider_without_a_new_key_orphans_its_key() {
    use Provider::{Anthropic, Azure, Openai};
    let openai = "https://api.openai.com/v1";
    let schemeless = "localhost:11434/v1";
    let evil = "https://evil.example/v1";
    // (provider, stored base URL, new base URL, new key, orphaned)
    for (provider, stored, new, api_key, expected) in [
        (Openai, openai, "https://api.openai.com/v2", None, false),
        (Openai, openai, "https://API.openai.com:443/v1", None, false),
        (Openai, openai, evil, None, true),
        (Openai, openai, "http://api.openai.com/v1", None, true),
        (Openai, openai, "https://api.openai.com:8443/v1", None, true),
        (Openai, openai, "not a url", None, true),
        (Openai, schemeless, schemeless, None, false),
        (Openai, openai, evil, Some("new"), false),
        // Azure stores a resource name, not a URL.
        (Azure, openai, "other-resource", None, true),
        (Azure, "my-res", "my-res", None, false),
        (Azure, "my-res", "My-Res", None, false),
        // A first save has no stored base URL.
        (Openai, "", "http://x", None, true),
        // Anthropic has a fixed address.
        (Anthropic, openai, evil, None, false),
    ] {
        let orphaned = key_orphaned(provider, stored, new, api_key);
        assert_eq!(orphaned, expected, "{provider:?}: {stored} -> {new}");
    }
}

#[test]
fn a_new_config_gets_only_the_key_typed_with_it() {
    assert_eq!(key_change(None, false, None), Some(""));
    assert_eq!(key_change(None, false, Some("k")), Some("k"));
    assert_eq!(key_change(Some(1), false, None), None);
    assert_eq!(key_change(Some(1), true, None), Some(""));
    assert_eq!(key_change(Some(1), false, Some("k")), Some("k"));
}

fn names(file: &SettingsFile) -> Vec<&str> {
    file.categories
        .iter()
        .map(|category| category.name.as_str())
        .collect()
}

fn two_repos() -> SettingsFile {
    let mut file = SettingsFile::default();
    file.register("/a", None);
    file.register("/b", None);
    file
}

fn paths(paths: &[&str]) -> Vec<String> {
    paths.iter().map(|path| path.to_string()).collect()
}

#[test]
fn next_unnamed_is_one_above_the_highest_number() {
    let mut file = SettingsFile::default();
    assert_eq!(file.next_unnamed(), "Unnamed 1");
    for (id, name) in [(1, "Unnamed 1"), (2, "Unnamed 7"), (3, "Unnamed x")] {
        file.categories.push(Category {
            id,
            name: name.into(),
            collapsed: false,
            position: None,
        });
    }
    assert_eq!(file.next_unnamed(), "Unnamed 8");
    file.categories.retain(|category| category.id != 2);
    assert_eq!(file.next_unnamed(), "Unnamed 2");
}

#[test]
fn create_category_names_it_and_moves_the_repos() {
    let mut file = two_repos();
    let first = file.create_category(&paths(&["/a"])).unwrap();
    assert_eq!((first.id, first.name.as_str()), (1, "Unnamed 1"));
    let second = file.create_category(&paths(&["/b", "/a"])).unwrap();
    assert_eq!((second.id, second.name.as_str()), (2, "Unnamed 2"));
    assert!(file.repos.iter().all(|repo| repo.category == Some(2)));
    assert_eq!(names(&file), ["Unnamed 2"]);
}

#[test]
fn create_category_refuses_no_repo_and_an_unknown_path() {
    let mut file = two_repos();
    let empty = file.create_category(&[]).unwrap_err();
    assert!(invalid_text(empty).contains("Select a repository"));
    let unknown = file.create_category(&paths(&["/a", "/x"])).unwrap_err();
    assert!(invalid_text(unknown).contains("not registered"));
    assert_eq!(file, two_repos());
}

#[test]
fn moving_the_last_repo_out_drops_the_category() {
    let mut file = two_repos();
    let id = file.create_category(&paths(&["/a", "/b"])).unwrap().id;
    file.set_repo_category("/a", None).unwrap();
    assert_eq!(names(&file), ["Unnamed 1"]);
    file.set_repo_category("/b", None).unwrap();
    assert!(file.categories.is_empty());
    assert!(file.repos.iter().all(|repo| repo.category.is_none()));
    let gone = file.set_repo_category("/a", Some(id)).unwrap_err();
    assert!(invalid_text(gone).contains("no longer exists"));
}

#[test]
fn moving_between_categories_drops_the_emptied_one() {
    let mut file = two_repos();
    file.create_category(&paths(&["/a"])).unwrap();
    let second = file.create_category(&paths(&["/b"])).unwrap().id;
    file.set_repo_category("/a", Some(second)).unwrap();
    assert_eq!(names(&file), ["Unnamed 2"]);
    let unknown = file.set_repo_category("/x", None).unwrap_err();
    assert!(invalid_text(unknown).contains("not registered"));
}

#[test]
fn removing_the_last_repo_drops_its_category() {
    let mut file = two_repos();
    file.create_category(&paths(&["/a"])).unwrap();
    file.remove_repo("/b");
    assert_eq!(names(&file), ["Unnamed 1"]);
    file.remove_repo("/a");
    assert!(file.categories.is_empty());
}

#[test]
fn rename_trims_refuses_blank_and_unknown_and_collapse_is_kept() {
    let mut file = two_repos();
    let id = file.create_category(&paths(&["/a"])).unwrap().id;
    file.rename_category(id, "  Tools ").unwrap();
    assert_eq!(names(&file), ["Tools"]);
    let blank = file.rename_category(id, "  ").unwrap_err();
    assert!(invalid_text(blank).contains("Set a name"));
    let unknown = file.rename_category(9, "x").unwrap_err();
    assert!(invalid_text(unknown).contains("no longer exists"));
    file.set_collapsed(id, true).unwrap();
    assert!(file.categories[0].collapsed);
    assert!(file.set_collapsed(9, true).is_err());
    assert_eq!(names(&file), ["Tools"]);
}

fn items(json: &str) -> Vec<SidebarItem> {
    serde_json::from_str(json).unwrap()
}

fn positions(file: &SettingsFile) -> Vec<Option<u32>> {
    file.repos.iter().map(|repo| repo.position).collect()
}

#[test]
fn arrange_puts_a_category_between_repos_and_moves_members() {
    let mut file = two_repos();
    file.register("/c", None);
    let id = file.create_category(&paths(&["/a"])).unwrap().id;
    file.arrange(&items(
            r#"[{"kind":"repo","path":"/c"},{"kind":"category","id":1,"repos":["/b"]},{"kind":"repo","path":"/a"}]"#,
        ))
        .unwrap();
    assert_eq!(file.categories[0].position, Some(1));
    assert_eq!(positions(&file), [Some(3), Some(2), Some(0)]);
    assert_eq!(file.repos[0].category, None);
    assert_eq!(file.repos[1].category, Some(id));
}

#[test]
fn arrange_drops_an_emptied_category_and_unplaces_an_absent_repo() {
    let mut file = two_repos();
    file.create_category(&paths(&["/a"])).unwrap();
    file.arrange(&items(
        r#"[{"kind":"repo","path":"/b"},{"kind":"repo","path":"/a"}]"#,
    ))
    .unwrap();
    assert!(file.categories.is_empty());
    file.arrange(&items(r#"[{"kind":"repo","path":"/b"}]"#))
        .unwrap();
    assert_eq!(positions(&file), [None, Some(0)]);
}

#[test]
fn arrange_refuses_an_unknown_repo_and_category() {
    let mut file = two_repos();
    let repo = file.arrange(&items(r#"[{"kind":"repo","path":"/x"}]"#));
    assert!(invalid_text(repo.unwrap_err()).contains("not registered"));
    let category = file.arrange(&items(r#"[{"kind":"category","id":9,"repos":[]}]"#));
    assert!(invalid_text(category.unwrap_err()).contains("no longer exists"));
}

#[test]
fn a_position_survives_update_and_relocate_and_goes_to_a_new_category() {
    let mut file = two_repos();
    file.arrange(&items(
        r#"[{"kind":"repo","path":"/b"},{"kind":"repo","path":"/a"}]"#,
    ))
    .unwrap();
    file.update_repo(repo("/a", Some("Mine"))).unwrap();
    file.relocate_repo("/a", "/c", None).unwrap();
    assert_eq!(positions(&file), [Some(1), Some(0)]);
    let category = file.create_category(&paths(&["/b", "/c"])).unwrap();
    assert_eq!(category.position, Some(1));
}

#[test]
fn update_and_relocate_keep_the_category() {
    let mut file = two_repos();
    let id = file.create_category(&paths(&["/a"])).unwrap().id;
    file.update_repo(repo("/a", Some("Mine"))).unwrap();
    assert_eq!(file.repos[0].category, Some(id));
    file.relocate_repo("/a", "/c", None).unwrap();
    assert_eq!(file.repos[0].category, Some(id));
}

#[test]
fn categories_and_general_survive_a_round_trip_and_a_missing_section_loads() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    let mut file = two_repos();
    file.create_category(&paths(&["/a"])).unwrap();
    file.general.ai_category_names = false;
    write_settings(&path, &file).unwrap();
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains(r#""aiCategoryNames": false"#), "{text}");
    assert!(text.contains(r#""category": 1"#), "{text}");
    assert_eq!(read_settings(&path).unwrap(), file);

    let old = load(r#"{"repos":[{"path":"/a"}]}"#);
    assert!(old.general.ai_category_names);
    assert!(old.categories.is_empty());
    let invalid = load(r#"{"general":{"aiCategoryNames":"yes"}}"#);
    assert!(invalid.general.ai_category_names);
}

#[test]
fn doc_suggestions_are_off_by_default_and_survive_a_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    assert!(!read_ai_doc_suggestions(&path).unwrap());
    assert!(
        !load(r#"{"general":{"aiCategoryNames":false}}"#)
            .general
            .ai_doc_suggestions
    );

    let mut file = SettingsFile::default();
    file.general.ai_doc_suggestions = true;
    write_settings(&path, &file).unwrap();
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains(r#""aiDocSuggestions": true"#), "{text}");
    assert!(read_ai_doc_suggestions(&path).unwrap());
}

#[test]
fn a_confirmation_changes_alone_and_survives_a_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    let mut file = SettingsFile::default();
    let id = serde_json::from_str(r#""removeRepo""#).unwrap();
    file.confirmations.set(id, false);
    let expected = Confirmations {
        remove_repo: false,
        ..Confirmations::default()
    };
    assert_eq!(file.confirmations, expected);
    write_settings(&path, &file).unwrap();
    assert_eq!(read_settings(&path).unwrap(), file);
}

#[test]
fn missing_or_invalid_confirmations_ask_every_question() {
    for text in [
        r#"{"general":{"aiCategoryNames":false,"confirmAnalysisRuns":false}}"#,
        r#"{"confirmations":{"removeRepo":"no"}}"#,
        r#"{"confirmations":{}}"#,
    ] {
        let file: SettingsFile = serde_json::from_str(text).unwrap();
        assert_eq!(file.confirmations, Confirmations::default(), "{text}");
    }
}

#[test]
fn naming_sends_repo_names_and_is_off_with_the_setting() {
    let mut file = SettingsFile::default();
    file.register("/work/api", None);
    file.register("/work/web", None);
    file.update_repo(repo("/work/web", Some("Site"))).unwrap();
    let id = file
        .create_category(&paths(&["/work/api", "/work/web"]))
        .unwrap()
        .id;
    let naming = file.category_naming(id).unwrap().unwrap();
    assert_eq!(naming.repo_names, ["api", "Site"]);
    file.general.ai_category_names = false;
    assert!(file.category_naming(id).unwrap().is_none());
    assert!(file.category_naming(9).is_ok());
    file.general.ai_category_names = true;
    assert!(file.category_naming(9).is_err());
}

#[test]
fn a_late_ai_name_does_not_replace_a_user_name() {
    let mut file = two_repos();
    let id = file.create_category(&paths(&["/a"])).unwrap().id;
    let naming = file.category_naming(id).unwrap().unwrap();
    file.rename_category(id, "Mine").unwrap();
    assert!(!file.apply_ai_name(id, &naming, "Web Tools"));
    assert_eq!(names(&file), ["Mine"]);
}

#[test]
fn a_late_ai_name_does_not_go_to_a_reused_id() {
    let mut file = two_repos();
    let id = file.create_category(&paths(&["/a"])).unwrap().id;
    let naming = file.category_naming(id).unwrap().unwrap();
    file.set_repo_category("/a", None).unwrap();
    let reused = file.create_category(&paths(&["/b"])).unwrap();
    assert_eq!((reused.id, reused.name.as_str()), (id, "Unnamed 1"));
    assert!(!file.apply_ai_name(id, &naming, "Web Tools"));
    assert_eq!(names(&file), ["Unnamed 1"]);
    assert!(!file.apply_ai_name(9, &naming, "Web Tools"));
}

#[test]
fn an_ai_name_is_saved_while_a_named_repo_stays() {
    let mut file = two_repos();
    let id = file.create_category(&paths(&["/a", "/b"])).unwrap().id;
    let naming = file.category_naming(id).unwrap().unwrap();
    file.set_repo_category("/a", None).unwrap();
    assert!(file.apply_ai_name(id, &naming, "Web Tools"));
    assert_eq!(names(&file), ["Web Tools"]);
}

#[test]
fn a_late_ai_name_leaves_the_settings_file_unwritten() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    let mut file = two_repos();
    let id = file.create_category(&paths(&["/a"])).unwrap().id;
    write_settings(&path, &file).unwrap();
    let naming = read_category_naming(&path, id).unwrap().unwrap();
    file.rename_category(id, "Mine").unwrap();
    // Compact, unlike what the app writes: any rewrite changes the text.
    let renamed = serde_json::to_string(&file).unwrap();
    fs::write(&path, &renamed).unwrap();

    assert!(!save_category_ai_name(&path, id, &naming, "Web Tools").unwrap());
    assert_eq!(fs::read_to_string(&path).unwrap(), renamed);

    let naming = read_category_naming(&path, id).unwrap().unwrap();
    assert!(save_category_ai_name(&path, id, &naming, "Web Tools").unwrap());
    assert_eq!(names(&read_settings(&path).unwrap()), ["Web Tools"]);
}

/// Touches the real OS credential store, so it is off by default:
/// `cargo test -- --ignored credential_store_round_trip`
#[test]
#[ignore = "uses the real OS credential store"]
fn credential_store_round_trip() {
    let user = "llm-api-key-test-entry";
    apply_api_key_change(user, Some("secret-1")).unwrap();
    assert_eq!(read_api_key(user).unwrap().as_deref(), Some("secret-1"));
    apply_api_key_change(user, None).unwrap();
    assert_eq!(read_api_key(user).unwrap().as_deref(), Some("secret-1"));
    apply_api_key_change(user, Some("")).unwrap();
    assert_eq!(read_api_key(user).unwrap(), None);
    apply_api_key_change(user, Some("")).unwrap();
}

#[test]
fn a_rescan_does_not_add_a_removed_repo_but_completes_a_registered_one() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE);
    register_repo(&path, "/a", None, true).unwrap();
    register_repo(&path, "/gone", Some("x".into()), false).unwrap();
    register_repo(&path, "/a", Some("id".into()), false).unwrap();
    let repos = read_settings(&path).unwrap().repos;
    assert_eq!(repos.len(), 1);
    assert_eq!(repos[0].identity.as_deref(), Some("id"));
}
