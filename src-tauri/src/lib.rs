#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod agent_context;
mod analysis;
mod categories;
mod doc_suggestions;
mod error;
mod files;
mod flows;
mod generated;
mod git;
mod llm;
mod metrics;
mod modules;
mod ops;
mod overview;
mod parse;
mod reports;
mod scan;
mod session;
mod settings;
mod store;
mod tray;
mod watch;
mod window;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() -> tauri::Result<()> {
    let mut builder = tauri::Builder::default();
    // Must be the first plugin. Not in debug builds: `tauri dev` must start while the installed app
    // is in the tray.
    if cfg!(not(debug_assertions)) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main_window(app);
        }));
    }
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(watch::RepoWatch::default())
        .setup(|app| {
            if let Some(window) = app.get_webview_window(window::MAIN_WINDOW) {
                // Best effort: the window must show with its default geometry when a restore fails.
                let _ = window::restore(&window);
                window::track(&window);
                window.show()?;
            }
            // Best effort: without a tray icon, a close ends the app.
            let _ = tray::attach(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            store::open_repo,
            settings::list_repos,
            settings::create_category,
            settings::set_repo_category,
            settings::arrange_sidebar,
            settings::rename_category,
            settings::set_category_collapsed,
            settings::save_general_settings,
            settings::save_confirmation,
            categories::name_category,
            settings::update_repo,
            settings::save_sidebar_width,
            settings::remove_repo,
            settings::relocate_repo,
            settings::load_session,
            settings::save_session,
            files::read_file,
            files::open_in_editor,
            metrics::file_metrics,
            git::git_state,
            git::repo_head,
            git::file_diff,
            git::list_branches,
            git::switch_branch,
            modules::load_modules,
            modules::module_relations,
            modules::generate_modules,
            ops::cancel_operation,
            flows::load_flows,
            flows::generate_flows,
            overview::load_overview,
            overview::generate_overview,
            doc_suggestions::suggest_overview_files,
            analysis::list_analyses,
            analysis::start_project_analysis,
            analysis::create_agent_prompt,
            analysis::start_flow_analysis,
            reports::list_reports,
            reports::delete_report,
            reports::save_agent_prompt,
            settings::get_settings,
            settings::save_config,
            settings::clone_config,
            settings::remove_config,
            llm::test_connection,
            settings::set_model_role,
            watch::watch_repo,
            watch::unwatch_repo,
            tray::hide_to_tray,
            window::show_window,
        ])
        .run(tauri::generate_context!())
}
