#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

mod analysis;
mod error;
mod files;
mod flows;
mod llm;
mod modules;
mod overview;
mod parse;
mod scan;
mod settings;
mod store;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() -> tauri::Result<()> {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            store::set_record_dir(&app.path().app_data_dir()?)?;
            if let Some(window) = app.get_webview_window("main") {
                window.show()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            store::open_repo,
            settings::list_repos,
            settings::update_repo,
            settings::save_sidebar_width,
            files::read_file,
            files::open_in_editor,
            modules::load_modules,
            modules::module_relations,
            modules::generate_modules,
            modules::cancel_generation,
            flows::load_flows,
            flows::generate_flows,
            overview::load_overview,
            overview::generate_overview,
            analysis::list_analyses,
            analysis::start_project_analysis,
            analysis::create_project_agent_prompt,
            analysis::start_flow_analysis,
            analysis::create_flow_agent_prompt,
            settings::get_settings,
            settings::save_config,
            settings::remove_config,
            llm::test_connection,
        ])
        .run(tauri::generate_context!())
}
