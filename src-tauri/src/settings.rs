//! App settings: one file, `settings.json`, in the app data folder, with one section per need. A new need
//! adds a section, never a new file. Sections today: the LLM configurations (provider, base URL, model,
//! effort) with the id of the active one (several configurations may share a provider), the sidebar
//! width, the register of opened repos with their style, the UI session and the window geometry.
//! API keys live only in the OS credential store, one entry per configuration: they are never written
//! to a file, logged, returned to the frontend or put into an error text.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use reqwest::Url;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::AppError;
use crate::session::{SessionUi, WindowState};
use crate::store::{repo_identity, temp_path, write_new};

const SETTINGS_FILE: &str = "settings.json";
const MIN_SIDEBAR_WIDTH: u32 = 180;
const MAX_SIDEBAR_WIDTH: u32 = 480;
const MAX_SESSION_TASKS: usize = 100;
// ponytail: one global lock, the file is tiny and writes are rare
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());
const KEY_SERVICE: &str = "ai-nspector";
const ANTHROPIC_BASE_URL: &str = "https://api.anthropic.com/v1";
const NO_STORE_HINT: &str = "No OS credential store available. On Linux, start a Secret Service provider \
(for example GNOME Keyring or KWallet). The API key is never saved as plain text";

/// How the client talks to the server: plain OpenAI-compatible, Azure Foundry, or the native Anthropic API.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Openai,
    Azure,
    Anthropic,
}

/// How much effort the model spends on an answer; only Anthropic receives it.
#[derive(Debug, Default, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    Low,
    Medium,
    #[default]
    High,
    Xhigh,
    Max,
}

/// The connection fields the user edits in the Settings screen for one configuration.
/// Empty strings mean "not set".
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmSettings {
    /// For Azure, the resource name.
    pub base_url: String,
    pub model: String,
    pub effort: Effort,
}

impl LlmSettings {
    fn normalized(self) -> Self {
        Self {
            base_url: self.base_url.trim().trim_end_matches('/').to_string(),
            model: self.model.trim().to_string(),
            effort: self.effort,
        }
    }
}

/// A configuration as the Settings screen sends it at Save; the id travels separately.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigDraft {
    name: String,
    provider: Provider,
    #[serde(flatten)]
    settings: LlmSettings,
}

/// A saved configuration. `name` is trimmed and unique ignoring case; `provider` never changes.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NamedConfig {
    id: u32,
    name: String,
    provider: Provider,
    #[serde(flatten)]
    settings: LlmSettings,
}

/// An opened repo and its optional style; `path` is the identity. `name` is shown instead of the folder name.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoEntry {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    /// The git root commits of the repo: proves at relocation that a folder holds the same repo, as the
    /// old folder is gone by then. Never sent to the frontend.
    #[serde(skip_serializing_if = "Option::is_none")]
    identity: Option<String>,
}

/// A registered repo as the frontend sees it.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoView {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    /// The folder is absent.
    missing: bool,
}

impl From<&RepoEntry> for RepoView {
    fn from(entry: &RepoEntry) -> Self {
        Self {
            path: entry.path.clone(),
            name: entry.name.clone(),
            icon: entry.icon.clone(),
            color: entry.color.clone(),
            missing: !Path::new(&entry.path).is_dir(),
        }
    }
}

/// Reads a section that falls back to its default when it is not valid: a damaged session or
/// window section must not take the configurations with it.
fn lenient<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned + Default,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// The content of `settings.json`; `configs` keeps creation order, `repos` keeps registration order.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SettingsFile {
    active: Option<u32>,
    configs: Vec<NamedConfig>,
    sidebar_width: Option<u32>,
    repos: Vec<RepoEntry>,
    #[serde(deserialize_with = "lenient")]
    session: SessionUi,
    #[serde(deserialize_with = "lenient")]
    window: Option<WindowState>,
}

impl SettingsFile {
    /// Stores `draft` under `id`, or under a new id when `id` is `None`, makes it the active
    /// configuration and returns its id.
    fn save(&mut self, id: Option<u32>, draft: ConfigDraft) -> Result<u32, AppError> {
        let name = draft.name.trim();
        if name.is_empty() {
            return Err(AppError::Invalid(
                "Set a name for the configuration.".into(),
            ));
        }
        let index = id.map(|id| self.index_of(id)).transpose()?;
        if index.is_some_and(|index| self.configs[index].provider != draft.provider) {
            return Err(AppError::Invalid(
                "The provider of a saved configuration cannot change.".into(),
            ));
        }
        let lowercase_name = name.to_lowercase();
        if self.configs.iter().any(|config| {
            Some(config.id) != id && config.name.trim().to_lowercase() == lowercase_name
        }) {
            return Err(AppError::Invalid(format!(
                "A configuration named \"{name}\" already exists."
            )));
        }
        let id = id.unwrap_or_else(|| self.next_id());
        let config = NamedConfig {
            id,
            name: name.to_string(),
            provider: draft.provider,
            settings: draft.settings,
        };
        match index {
            Some(index) => self.configs[index] = config,
            None => self.configs.push(config),
        }
        self.active = Some(id);
        Ok(id)
    }

    /// Forgets the configuration `id`; no configuration is active when it was the active one.
    fn remove(&mut self, id: u32) -> Result<(), AppError> {
        let index = self.index_of(id)?;
        self.configs.remove(index);
        if self.active == Some(id) {
            self.active = None;
        }
        Ok(())
    }

    /// Appends `path` with no style unless it is already registered; a registered repo without
    /// identity takes `identity`. Returns whether the register changed.
    fn register(&mut self, path: &str, identity: Option<String>) -> bool {
        match self.repos.iter_mut().find(|repo| repo.path == path) {
            Some(repo) if repo.identity.is_none() && identity.is_some() => {
                repo.identity = identity;
                true
            }
            Some(_) => false,
            None => {
                self.repos.push(RepoEntry {
                    path: path.to_string(),
                    name: None,
                    icon: None,
                    color: None,
                    identity,
                });
                true
            }
        }
    }

    /// Replaces the style of the registered repo with the same path as `entry`.
    fn update_repo(&mut self, entry: RepoEntry) -> Result<(), AppError> {
        let index = self.repo_index(&entry.path)?;
        let identity = self.repos[index].identity.take();
        self.repos[index] = RepoEntry { identity, ..entry };
        Ok(())
    }

    /// Forgets the repo at `path`, in the register and in the session. No file is touched.
    fn remove_repo(&mut self, path: &str) {
        self.repos.retain(|repo| repo.path != path);
        self.session.forget_repo(path);
    }

    /// Moves the repo at `old` with its style and session location to the folder `new`, whose
    /// git identity is `new_identity`. The folder must hold the same repo: the same root commits.
    /// A repo registered without identity cannot be checked and takes the new one.
    fn relocate_repo(
        &mut self,
        old: &str,
        new: &str,
        new_identity: Option<String>,
    ) -> Result<&RepoEntry, AppError> {
        let index = self.repo_index(old)?;
        if old != new && self.repos.iter().any(|repo| repo.path == new) {
            return Err(AppError::Invalid(format!(
                "{new} is already in the list as another repository."
            )));
        }
        let identity = &self.repos[index].identity;
        if identity.is_some() && *identity != new_identity {
            return Err(AppError::Invalid(format!(
                "{new} is not the same repository: its git history differs."
            )));
        }
        self.session.move_repo(old, new);
        let repo = &mut self.repos[index];
        repo.path = new.to_string();
        repo.identity = new_identity;
        Ok(repo)
    }

    fn repo_index(&self, path: &str) -> Result<usize, AppError> {
        self.repos
            .iter()
            .position(|repo| repo.path == path)
            .ok_or_else(|| AppError::Invalid("This repository is not registered.".into()))
    }

    fn base_url_of(&self, id: Option<u32>) -> &str {
        id.and_then(|id| self.configs.iter().find(|config| config.id == id))
            .map_or("", |config| config.settings.base_url.as_str())
    }

    fn index_of(&self, id: u32) -> Result<usize, AppError> {
        self.configs
            .iter()
            .position(|config| config.id == id)
            .ok_or_else(|| AppError::Invalid("This configuration no longer exists.".into()))
    }

    fn next_id(&self) -> u32 {
        self.configs
            .iter()
            .map(|config| config.id)
            .max()
            .map_or(1, |max| max + 1)
    }

    fn into_active_config(self) -> Result<NamedConfig, AppError> {
        let configs = self.configs;
        self.active
            .and_then(|id| configs.into_iter().find(|config| config.id == id))
            .ok_or_else(|| {
                AppError::Invalid("Choose a configuration in Settings and save it.".into())
            })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigView {
    #[serde(flatten)]
    config: NamedConfig,
    has_api_key: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    active: Option<u32>,
    configs: Vec<ConfigView>,
    sidebar_width: Option<u32>,
}

/// Complete connection data for one LLM call. No `Debug`: it holds the API key.
pub struct LlmConfig {
    pub provider: Provider,
    pub base_url: String,
    pub model: String,
    pub effort: Effort,
    /// Empty for servers without authentication (for example a local Ollama); never empty for Azure and Anthropic.
    pub api_key: String,
}

pub(crate) fn settings_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Platform("Cannot find the app data folder".into(), e.into()))?;
    Ok(dir.join(SETTINGS_FILE))
}

/// Held during each read-modify-write of the file: `open_repo` registers from a blocking task
/// while the UI can save settings. A panic under the lock leaves the file intact, so poison is ignored.
fn lock_settings() -> MutexGuard<'static, ()> {
    SETTINGS_LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

fn read_settings(path: &Path) -> Result<SettingsFile, AppError> {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| {
            AppError::Json(format!("Settings file {} is not valid", path.display()), e)
        }),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(SettingsFile::default()),
        Err(e) => Err(AppError::Io(format!("Cannot read {}", path.display()), e)),
    }
}

fn write_settings(path: &Path, settings: &SettingsFile) -> Result<(), AppError> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| AppError::Io(format!("Cannot create {}", dir.display()), e))?;
    }
    let text = serde_json::to_string_pretty(settings)
        .map_err(|e| AppError::Json("Cannot serialize settings".into(), e))?;
    // Written to a temp file first: a crash or a full disk never leaves a half-written file that
    // would lose all configurations.
    let temp = temp_path(path);
    write_new(&temp, &text)?;
    fs::rename(&temp, path).map_err(|e| AppError::Io(format!("Cannot write {}", path.display()), e))
}

/// The credential store is installed by `keyring` itself on the first `Entry::new`
/// (feature `v1`, once per process); here only its failure is turned into a clear error.
fn key_entry(user: &str) -> Result<keyring::Entry, AppError> {
    open_entry(user, NO_STORE_HINT)
}

/// The credential store entry of `user`; `no_store_hint` is the error text when there is no store.
pub(crate) fn open_entry(user: &str, no_store_hint: &str) -> Result<keyring::Entry, AppError> {
    if let Err(e) = keyring::Entry::store_status() {
        return Err(AppError::Platform(no_store_hint.into(), e.into()));
    }
    keyring::Entry::new(KEY_SERVICE, user).map_err(|e| {
        AppError::Platform("Cannot open the OS credential store entry".into(), e.into())
    })
}

/// `Ok(None)` when no key is stored. Also `Ok(None)` when there is no credential store:
/// then no key can exist, and local servers need none.
fn read_api_key(user: &str) -> Result<Option<String>, AppError> {
    if keyring::Entry::store_status().is_err() {
        return Ok(None);
    }
    match key_entry(user)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(AppError::Platform(
            "Cannot read the API key from the OS credential store".into(),
            e.into(),
        )),
    }
}

/// `None` keeps the stored key, an empty string deletes it, other text replaces it.
/// Without a credential store a delete succeeds: no key can exist, as in `read_api_key`.
fn apply_api_key_change(user: &str, change: Option<&str>) -> Result<(), AppError> {
    match change {
        None => Ok(()),
        Some("") if keyring::Entry::store_status().is_err() => Ok(()),
        Some("") => match key_entry(user)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(AppError::Platform(
                "Cannot delete the API key from the OS credential store".into(),
                e.into(),
            )),
        },
        Some(key) => key_entry(user)?.set_password(key).map_err(|e| {
            AppError::Platform(
                "Cannot save the API key in the OS credential store".into(),
                e.into(),
            )
        }),
    }
}

/// The credential store entry that holds the key of configuration `id`.
fn key_user(id: u32) -> String {
    format!("llm-key-{id}")
}

/// True when a save moves a configuration to another origin (scheme, host, port) than its stored
/// base URL and gives no new key: the stored key must not go to the new host. Anthropic has a fixed
/// address, so its key is never orphaned.
fn key_orphaned(
    provider: Provider,
    stored_base_url: &str,
    new_base_url: &str,
    api_key: Option<&str>,
) -> bool {
    if provider == Provider::Anthropic || api_key.is_some() || stored_base_url == new_base_url {
        return false;
    }
    match (Url::parse(stored_base_url), Url::parse(new_base_url)) {
        (Ok(stored), Ok(new)) => stored.origin() != new.origin(),
        _ => !stored_base_url.eq_ignore_ascii_case(new_base_url),
    }
}

/// The change a save of configuration `id` (`None` for a new one) applies to its key, in the form of
/// `apply_api_key_change`. A new configuration only ever has the key typed with it: its id can be reused
/// and still own a stale credential store entry.
fn key_change(id: Option<u32>, orphaned: bool, api_key: Option<&str>) -> Option<&str> {
    if orphaned || (id.is_none() && api_key.is_none()) {
        Some("")
    } else {
        api_key
    }
}

/// Azure takes only the resource name and builds the host from it, so the key goes to Azure only.
/// The allowed characters follow the Azure resource naming rules; 63 is the DNS label limit.
fn azure_base_url(resource: &str) -> Result<String, AppError> {
    if resource.is_empty() {
        return Err(AppError::Invalid(
            "Set the resource name in Settings.".into(),
        ));
    }
    let valid = resource
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !resource.starts_with('-')
        && !resource.ends_with('-')
        && resource.len() <= 63;
    if !valid {
        return Err(AppError::Invalid(format!(
            "The resource name \"{resource}\" is not valid. Use only the name, for example my-resource: letters, digits and hyphens."
        )));
    }
    Ok(format!("https://{resource}.openai.azure.com/openai/v1"))
}

/// Refuses at Save an Azure base URL that `azure_base_url` would refuse at the first LLM call.
fn validate_base_url(provider: Provider, settings: &LlmSettings) -> Result<(), AppError> {
    if provider == Provider::Azure {
        azure_base_url(&settings.base_url)?;
    }
    Ok(())
}

/// Anthropic has one fixed address, so its stored base URL is ignored.
fn require_complete(
    provider: Provider,
    settings: LlmSettings,
    api_key: String,
) -> Result<LlmConfig, AppError> {
    let base_url = match provider {
        Provider::Openai => settings.base_url,
        Provider::Azure => azure_base_url(&settings.base_url)?,
        Provider::Anthropic => ANTHROPIC_BASE_URL.into(),
    };
    if base_url.is_empty() {
        return Err(AppError::Invalid("Set the base URL in Settings.".into()));
    }
    if settings.model.is_empty() {
        let name = match provider {
            Provider::Openai | Provider::Anthropic => "model name",
            Provider::Azure => "deployment name",
        };
        return Err(AppError::Invalid(format!("Set the {name} in Settings.")));
    }
    // Only OpenAI-compatible servers can run without authentication.
    if provider != Provider::Openai && api_key.is_empty() {
        return Err(AppError::Invalid("Set the API key in Settings.".into()));
    }
    Ok(LlmConfig {
        provider,
        base_url,
        model: settings.model,
        effort: settings.effort,
        api_key,
    })
}

pub(crate) fn load_llm_config(app: &AppHandle) -> Result<LlmConfig, AppError> {
    let config = read_settings(&settings_path(app)?)?.into_active_config()?;
    let api_key = read_api_key(&key_user(config.id))?.unwrap_or_default();
    require_complete(config.provider, config.settings, api_key)
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<SettingsView, AppError> {
    let file = read_settings(&settings_path(&app)?)?;
    let configs = file
        .configs
        .into_iter()
        .map(|config| {
            let has_api_key = read_api_key(&key_user(config.id))?.is_some();
            Ok(ConfigView {
                config,
                has_api_key,
            })
        })
        .collect::<Result<_, AppError>>()?;
    Ok(SettingsView {
        active: file.active,
        configs,
        sidebar_width: file.sidebar_width,
    })
}

/// Adds the repo at `repo` to the register of the settings file `path` unless it is already there;
/// `identity` is its git identity (see `RepoEntry`).
pub(crate) fn register_repo(
    path: &Path,
    repo: &str,
    identity: Option<String>,
) -> Result<(), AppError> {
    let _lock = lock_settings();
    let mut file = read_settings(path)?;
    if !file.register(repo, identity) {
        return Ok(());
    }
    write_settings(path, &file)
}

#[tauri::command]
pub fn list_repos(app: AppHandle) -> Result<Vec<RepoView>, AppError> {
    let file = read_settings(&settings_path(&app)?)?;
    Ok(file.repos.iter().map(RepoView::from).collect())
}

/// Removes a repo from the register and from the session. The folder and its `.ainspector` stay.
#[tauri::command]
pub fn remove_repo(app: AppHandle, path: String) -> Result<(), AppError> {
    let settings_file = settings_path(&app)?;
    let _lock = lock_settings();
    let mut file = read_settings(&settings_file)?;
    file.remove_repo(&path);
    write_settings(&settings_file, &file)
}

/// Points a registered repo to the folder `new_path`, which must hold the same repo. The style moves
/// with it.
#[tauri::command]
pub async fn relocate_repo(
    app: AppHandle,
    old_path: String,
    new_path: String,
) -> Result<RepoView, AppError> {
    let settings_file = settings_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !Path::new(&new_path).is_dir() {
            return Err(AppError::Invalid(format!("{new_path} is not a folder.")));
        }
        // Outside the lock: git can take seconds on a long history.
        let identity = repo_identity(Path::new(&new_path));
        let _lock = lock_settings();
        let mut file = read_settings(&settings_file)?;
        let view = RepoView::from(file.relocate_repo(&old_path, &new_path, identity)?);
        write_settings(&settings_file, &file)?;
        Ok(view)
    })
    .await
    .map_err(|e| AppError::Platform("relocating did not finish".into(), e.into()))?
}

#[tauri::command]
pub fn load_session(app: AppHandle) -> Result<SessionUi, AppError> {
    Ok(read_settings(&settings_path(&app)?)?.session)
}

fn clamp_session(ui: &mut SessionUi) {
    ui.right_sidebar.width = ui
        .right_sidebar
        .width
        .map(|width| width.clamp(MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH));
    ui.tasks.truncate(MAX_SESSION_TASKS);
}

/// Saves the UI session; the width of the right sidebar is kept between `MIN_SIDEBAR_WIDTH` and
/// `MAX_SIDEBAR_WIDTH`, and only the newest `MAX_SESSION_TASKS` tasks are kept.
#[tauri::command]
pub fn save_session(app: AppHandle, mut ui: SessionUi) -> Result<(), AppError> {
    clamp_session(&mut ui);
    let path = settings_path(&app)?;
    let _lock = lock_settings();
    let mut file = read_settings(&path)?;
    file.session = ui;
    write_settings(&path, &file)
}

pub(crate) fn load_window_state(app: &AppHandle) -> Result<Option<WindowState>, AppError> {
    Ok(read_settings(&settings_path(app)?)?.window)
}

pub(crate) fn save_window_state(app: &AppHandle, state: WindowState) -> Result<(), AppError> {
    let path = settings_path(app)?;
    let _lock = lock_settings();
    let mut file = read_settings(&path)?;
    file.window = Some(state);
    write_settings(&path, &file)
}

/// Sets the style of a registered repo; a blank `name` means "show the folder name".
#[tauri::command]
pub fn update_repo(
    app: AppHandle,
    path: String,
    name: Option<String>,
    icon: Option<String>,
    color: Option<String>,
) -> Result<(), AppError> {
    let name = name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());
    let settings_file = settings_path(&app)?;
    let _lock = lock_settings();
    let mut file = read_settings(&settings_file)?;
    file.update_repo(RepoEntry {
        path,
        name,
        icon,
        color,
        identity: None, // kept by `update_repo`
    })?;
    write_settings(&settings_file, &file)
}

/// Saves the sidebar width in pixels, kept between `MIN_SIDEBAR_WIDTH` and `MAX_SIDEBAR_WIDTH`.
#[tauri::command]
pub fn save_sidebar_width(app: AppHandle, width: u32) -> Result<(), AppError> {
    let path = settings_path(&app)?;
    let _lock = lock_settings();
    let mut file = read_settings(&path)?;
    file.sidebar_width = Some(width.clamp(MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH));
    write_settings(&path, &file)
}

/// Saves `config` under `id`, or as a new configuration when `id` is `None`, makes it the active one
/// and returns its id. `api_key` goes to the key of that configuration: `None` keeps it, `""` deletes
/// it, other text replaces it.
#[tauri::command]
pub fn save_config(
    app: AppHandle,
    id: Option<u32>,
    config: ConfigDraft,
    api_key: Option<String>,
) -> Result<u32, AppError> {
    let path = settings_path(&app)?;
    let draft = ConfigDraft {
        settings: config.settings.normalized(),
        ..config
    };
    validate_base_url(draft.provider, &draft.settings)?;
    let api_key = api_key.as_deref().map(str::trim);
    let _lock = lock_settings();
    // An unreadable file holds the other configurations too, so it is never overwritten.
    let mut file = read_settings(&path)?;
    let orphaned = key_orphaned(
        draft.provider,
        file.base_url_of(id),
        &draft.settings.base_url,
        api_key,
    );
    let change = key_change(id, orphaned, api_key);
    let id = file.save(id, draft)?;
    // The key goes first: when the credential store fails, nothing is saved.
    apply_api_key_change(&key_user(id), change)?;
    write_settings(&path, &file)?;
    Ok(id)
}

/// Deletes the stored key and the configuration `id`; a missing key is not an error.
#[tauri::command]
pub fn remove_config(app: AppHandle, id: u32) -> Result<(), AppError> {
    let path = settings_path(&app)?;
    let _lock = lock_settings();
    let mut file = read_settings(&path)?;
    file.remove(id)?;
    apply_api_key_change(&key_user(id), Some(""))?;
    write_settings(&path, &file)
}

#[cfg(test)]
mod tests {
    use super::*;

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

    /// "Local" (id 1, OpenAI-compatible) and the active "Work" (id 2, Azure).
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
    fn write_then_read_keeps_two_configs_and_the_active_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join(SETTINGS_FILE);
        write_settings(&path, &two_configs()).unwrap();

        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains(r#""active": 2"#), "{text}");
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
        }
    }

    #[test]
    fn missing_file_has_no_repos() {
        let dir = tempfile::tempdir().unwrap();
        let file = read_settings(&dir.path().join(SETTINGS_FILE)).unwrap();
        assert!(file.repos.is_empty());
        assert_eq!(file.sidebar_width, None);
    }

    #[test]
    fn registering_a_repo_twice_keeps_one_entry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-data").join(SETTINGS_FILE);
        register_repo(&path, "/a", None).unwrap();
        register_repo(&path, "/b", None).unwrap();
        register_repo(&path, "/a", None).unwrap();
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

    use crate::session::{Bounds, Pane, PersistedTask, RepoLocation, RightSidebar, TaskState};

    fn location(path: &str) -> RepoLocation {
        RepoLocation {
            path: path.into(),
            project_id: None,
            module_id: None,
            tab: None,
            file: None,
            flow: None,
            overview_expanded: None,
        }
    }

    fn session() -> SessionUi {
        SessionUi {
            open_repos: vec![location("/a"), location("/b")],
            active_repo: Some("/a".into()),
            settings_open: true,
            right_sidebar: RightSidebar {
                open: true,
                pane: Pane::Tasks,
                width: Some(320),
            },
            focus_id: Some("f".into()),
            tasks: vec![finished_task(1)],
        }
    }

    fn finished_task(id: u64) -> PersistedTask {
        PersistedTask {
            id,
            title: "t".into(),
            repo_root: "/a".into(),
            repo_name: "a".into(),
            key: "k".into(),
            project_id: None,
            module_id: None,
            kind: None,
            last_duration_secs: None,
            started_at: 1_700_000_000_000,
            stage: "s".into(),
            stats: None,
            streamed: String::new(),
            analysis: None,
            state: TaskState::Failed { error: "e".into() },
            expanded: Some(true),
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
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SETTINGS_FILE);
        fs::write(
            &path,
            r#"{"active":1,"configs":[{"id":1,"name":"n","provider":"openai","baseUrl":"http://x","model":"m"}],
            "session":{"activeRepo":"/a","tasks":[{"id":"x","state":{"kind":"bogus"}}]}}"#,
        )
        .unwrap();
        let file = read_settings(&path).unwrap();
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
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SETTINGS_FILE);
        fs::write(
            &path,
            r#"{"active":1,"sidebarWidth":300,"configs":[{"id":1,"name":"n","provider":"openai","baseUrl":"http://x","model":"m"}],
            "session":{"openRepos":"nope"},"window":[1,2]}"#,
        )
        .unwrap();
        let file = read_settings(&path).unwrap();
        assert_eq!(file.session, SessionUi::default());
        assert_eq!(file.window, None);
        assert_eq!(file.configs.len(), 1);
        assert_eq!(file.sidebar_width, Some(300));
    }

    #[test]
    fn an_unknown_pane_loads_as_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SETTINGS_FILE);
        fs::write(
            &path,
            r#"{"session":{"activeRepo":"/a","rightSidebar":{"open":true,"pane":"history"}}}"#,
        )
        .unwrap();
        let session = read_settings(&path).unwrap().session;
        assert_eq!(session.active_repo.as_deref(), Some("/a"));
        assert!(session.right_sidebar.open);
        assert_eq!(session.right_sidebar.pane, Pane::Tasks);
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
        assert_eq!(file.session.open_repos[0].path, "/c");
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
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SETTINGS_FILE);
        fs::write(
            &path,
            r#"{"active":1,"configs":[{"id":1,"name":"n","provider":"openai","baseUrl":"http://x","model":"m"}]}"#,
        )
        .unwrap();
        let config = read_settings(&path).unwrap().into_active_config().unwrap();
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
    fn save_trims_the_name_and_makes_the_config_active() {
        let mut file = two_configs();
        let id = file
            .save(Some(1), draft("  Home  ", Provider::Openai, "http://x"))
            .unwrap();
        assert_eq!(id, 1);
        assert_eq!(file.active, Some(1));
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
        file.remove(1).unwrap();
        assert_eq!(
            file.save(None, draft("c", Provider::Openai, "")).unwrap(),
            3
        );
        file.remove(2).unwrap();
        file.remove(3).unwrap();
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

    #[test]
    fn remove_keeps_the_other_config_and_clears_only_a_matching_active() {
        let mut file = two_configs();
        file.remove(1).unwrap();
        assert_eq!(file.active, Some(2));
        assert_eq!(file.configs.len(), 1);
        assert_eq!(file.configs[0].id, 2);

        let mut file = two_configs();
        file.remove(2).unwrap();
        assert_eq!(file.active, None);
        assert_eq!(file.configs.len(), 1);
        assert_eq!(file.configs[0].id, 1);
    }

    #[test]
    fn stored_base_url_is_found_by_id() {
        let file = two_configs();
        assert_eq!(file.base_url_of(Some(2)), "my-resource");
        assert_eq!(file.base_url_of(Some(9)), "");
        assert_eq!(file.base_url_of(None), "");
    }

    #[test]
    fn load_without_an_active_config_asks_to_choose_one() {
        let none_active = SettingsFile {
            active: None,
            ..two_configs()
        };
        let active_missing = SettingsFile {
            active: Some(9),
            ..two_configs()
        };
        for file in [none_active, active_missing] {
            let error = file.into_active_config().unwrap_err();
            assert!(invalid_text(error).contains("Choose a configuration"));
        }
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
        let azure = |resource: &str| {
            require_complete(Provider::Azure, settings(resource, "dep"), "k".into())
        };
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
            let config =
                require_complete(Provider::Anthropic, anthropic(stored, "claude"), "k".into())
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
        let stored = "https://api.openai.com/v1";
        let orphaned = |provider, new: &str, api_key| key_orphaned(provider, stored, new, api_key);
        assert!(!orphaned(
            Provider::Openai,
            "https://api.openai.com/v2",
            None
        ));
        assert!(!orphaned(
            Provider::Openai,
            "https://API.openai.com:443/v1",
            None
        ));
        assert!(orphaned(Provider::Openai, "https://evil.example/v1", None));
        assert!(orphaned(Provider::Openai, "http://api.openai.com/v1", None));
        assert!(orphaned(
            Provider::Openai,
            "https://api.openai.com:8443/v1",
            None
        ));
        assert!(orphaned(Provider::Openai, "not a url", None));
        let schemeless = "localhost:11434/v1";
        assert!(!key_orphaned(
            Provider::Openai,
            schemeless,
            schemeless,
            None
        ));
        assert!(!orphaned(
            Provider::Openai,
            "https://evil.example/v1",
            Some("new")
        ));
        // Azure stores a resource name, not a URL.
        assert!(orphaned(Provider::Azure, "other-resource", None));
        assert!(!key_orphaned(Provider::Azure, "my-res", "my-res", None));
        assert!(!key_orphaned(Provider::Azure, "my-res", "My-Res", None));
        // A first save has no stored base URL.
        assert!(key_orphaned(Provider::Openai, "", "http://x", None));
        // Anthropic has a fixed address.
        assert!(!orphaned(
            Provider::Anthropic,
            "https://evil.example/v1",
            None
        ));
    }

    #[test]
    fn a_new_config_gets_only_the_key_typed_with_it() {
        assert_eq!(key_change(None, false, None), Some(""));
        assert_eq!(key_change(None, false, Some("k")), Some("k"));
        assert_eq!(key_change(Some(1), false, None), None);
        assert_eq!(key_change(Some(1), true, None), Some(""));
        assert_eq!(key_change(Some(1), false, Some("k")), Some("k"));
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
}
