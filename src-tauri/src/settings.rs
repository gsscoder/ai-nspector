//! App settings: one file, `settings.json`, in the app data folder, with one section per need. A new need
//! adds a section, never a new file. Sections today: the LLM configurations (provider, base URL, model,
//! effort) with the ids of the Core and Helper ones (several configurations may share a provider), the sidebar
//! width, the register of opened repos with their style and category, the repo categories, the general
//! options, the confirmations the user can turn off, the UI session and the window geometry.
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
use crate::git::repo_identity;
use crate::ops::run_blocking_as;
use crate::session::{SessionUi, WindowState};
use crate::store::{temp_path, write_new};

const SETTINGS_FILE: &str = "settings.json";
const MIN_SIDEBAR_WIDTH: u32 = 180;
const MAX_SIDEBAR_WIDTH: u32 = 560;
const MAX_SESSION_TASKS: usize = 100;
const UNNAMED_PREFIX: &str = "Unnamed ";
// ponytail: one global lock, the file is tiny and writes are rare
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());
const KEY_SERVICE: &str = "code-probe";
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

/// What an LLM configuration is used for: `Core` does the main work (overviews, modules, flows,
/// analyses), `Helper` does small tasks (category names, overview file suggestions).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelRole {
    Core,
    Helper,
}

impl ModelRole {
    fn label(self) -> &'static str {
        match self {
            Self::Core => "Core",
            Self::Helper => "Helper",
        }
    }
}

/// The configuration id of each role; `None` until the first configuration is saved.
#[derive(Debug, Default, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelRoles {
    core: Option<u32>,
    helper: Option<u32>,
}

impl ModelRoles {
    fn get(&self, role: ModelRole) -> Option<u32> {
        match role {
            ModelRole::Core => self.core,
            ModelRole::Helper => self.helper,
        }
    }

    fn set(&mut self, role: ModelRole, id: u32) {
        match role {
            ModelRole::Core => self.core = Some(id),
            ModelRole::Helper => self.helper = Some(id),
        }
    }

    /// The first role that uses the configuration `id`.
    fn role_of(&self, id: u32) -> Option<ModelRole> {
        [ModelRole::Core, ModelRole::Helper]
            .into_iter()
            .find(|role| self.get(*role) == Some(id))
    }
}

/// The connection fields the user edits in the Settings screen for one configuration.
/// Empty strings mean "not set".
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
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
    /// The id of the category that holds the repo.
    #[serde(skip_serializing_if = "Option::is_none")]
    category: Option<u32>,
    /// The place in the sidebar, counted over all rows from the top; `None` until the user drags a row.
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<u32>,
}

impl RepoEntry {
    /// The name the sidebar shows: the custom name, else the folder name.
    fn display_name(&self) -> String {
        self.name.clone().unwrap_or_else(|| {
            Path::new(&self.path).file_name().map_or_else(
                || self.path.clone(),
                |name| name.to_string_lossy().into_owned(),
            )
        })
    }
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
    #[serde(skip_serializing_if = "Option::is_none")]
    category: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<u32>,
    /// The folder is absent.
    missing: bool,
}

/// A group of repos in the sidebar; the id is the identity, so names may repeat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    id: u32,
    name: String,
    collapsed: bool,
    /// The place in the sidebar, counted over all rows from the top; `None` until the user drags a row.
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<u32>,
}

/// One top-level entry of the sidebar, in the order the user arranged.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SidebarItem {
    Repo { path: String },
    Category { id: u32, repos: Vec<String> },
}

/// The registered repos and the categories they belong to, read together so they always agree.
#[derive(Serialize)]
pub struct ReposView {
    repos: Vec<RepoView>,
    categories: Vec<Category>,
}

/// Options that are not about one repo or one LLM configuration.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct General {
    /// Whether new categories get a name from the Helper LLM.
    ai_category_names: bool,
    /// Whether the Helper LLM suggests the overview files; off, the name rules of the scan do.
    ai_doc_suggestions: bool,
}

impl Default for General {
    fn default() -> Self {
        Self {
            ai_category_names: true,
            ai_doc_suggestions: false,
        }
    }
}

/// A question the user can turn off.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfirmationId {
    AnalysisRuns,
    RemoveRepo,
    RegeneratePrompt,
}

/// Whether the app asks before each action.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Confirmations {
    /// Before an analysis run of more than one LLM request.
    analysis_runs: bool,
    remove_repo: bool,
    /// Before a new agent prompt replaces the edits of the user.
    regenerate_prompt: bool,
}

impl Confirmations {
    fn set(&mut self, id: ConfirmationId, ask: bool) {
        match id {
            ConfirmationId::AnalysisRuns => self.analysis_runs = ask,
            ConfirmationId::RemoveRepo => self.remove_repo = ask,
            ConfirmationId::RegeneratePrompt => self.regenerate_prompt = ask,
        }
    }
}

impl Default for Confirmations {
    fn default() -> Self {
        Self {
            analysis_runs: true,
            remove_repo: true,
            regenerate_prompt: true,
        }
    }
}

/// What the AI naming of one category needs, read before the LLM call. The repos are the ones named
/// to the LLM: only they can still justify the answer when it arrives.
pub(crate) struct CategoryNaming {
    name: String,
    paths: Vec<String>,
    pub repo_names: Vec<String>,
}

impl From<&RepoEntry> for RepoView {
    fn from(entry: &RepoEntry) -> Self {
        Self {
            path: entry.path.clone(),
            name: entry.name.clone(),
            icon: entry.icon.clone(),
            color: entry.color.clone(),
            category: entry.category,
            position: entry.position,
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
    roles: ModelRoles,
    configs: Vec<NamedConfig>,
    sidebar_width: Option<u32>,
    repos: Vec<RepoEntry>,
    #[serde(deserialize_with = "lenient")]
    session: SessionUi,
    #[serde(deserialize_with = "lenient")]
    window: Option<WindowState>,
    #[serde(deserialize_with = "lenient")]
    general: General,
    #[serde(deserialize_with = "lenient")]
    confirmations: Confirmations,
    categories: Vec<Category>,
}

impl SettingsFile {
    /// Stores `draft` under `id`, or under a new id when `id` is `None`, gives it every role that has no
    /// configuration yet and returns its id.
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
        for role in [ModelRole::Core, ModelRole::Helper] {
            if self.roles.get(role).is_none() {
                self.roles.set(role, id);
            }
        }
        Ok(id)
    }

    /// Saves a copy of the configuration `id` under the next free name and returns the new id.
    fn clone_config(&mut self, id: u32) -> Result<u32, AppError> {
        let source = &self.configs[self.index_of(id)?];
        let draft = ConfigDraft {
            name: self.clone_name(&source.name),
            provider: source.provider,
            settings: source.settings.clone(),
        };
        self.save(None, draft)
    }

    /// `<base> (n)` with the lowest `n` from 1 that no configuration has, ignoring case; `base` is
    /// `name` without a final ` (<number>)`.
    fn clone_name(&self, name: &str) -> String {
        let name = name.trim();
        let base = name
            .strip_suffix(')')
            .and_then(|rest| rest.rsplit_once(" ("))
            .filter(|(_, digits)| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
            .map_or(name, |(base, _)| base);
        let taken: Vec<String> = self
            .configs
            .iter()
            .map(|config| config.name.trim().to_lowercase())
            .collect();
        let mut n = 1_u32;
        loop {
            let candidate = format!("{base} ({n})");
            if !taken.contains(&candidate.to_lowercase()) {
                return candidate;
            }
            n += 1;
        }
    }

    /// Forgets the configuration `id`. A configuration that a role uses stays while others exist;
    /// the last one takes the roles with it.
    fn remove(&mut self, id: u32) -> Result<(), AppError> {
        let index = self.index_of(id)?;
        if self.configs.len() == 1 {
            self.roles = ModelRoles::default();
        } else if let Some(role) = self.roles.role_of(id) {
            return Err(AppError::Invalid(format!(
                "Used as {} model. Select another configuration in LLM setup first.",
                role.label()
            )));
        }
        self.configs.remove(index);
        Ok(())
    }

    /// Makes the configuration `id` the one of `role`.
    fn set_role(&mut self, role: ModelRole, id: u32) -> Result<(), AppError> {
        self.index_of(id)?;
        self.roles.set(role, id);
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
                    category: None,
                    position: None,
                });
                true
            }
        }
    }

    /// Replaces the style of the registered repo with the same path as `entry`; its identity,
    /// category and position stay.
    fn update_repo(&mut self, entry: RepoEntry) -> Result<(), AppError> {
        let index = self.repo_index(&entry.path)?;
        let repo = &mut self.repos[index];
        repo.name = entry.name;
        repo.icon = entry.icon;
        repo.color = entry.color;
        Ok(())
    }

    /// Forgets the repo at `path`, in the register and in the session. No file is touched.
    fn remove_repo(&mut self, path: &str) {
        self.repos.retain(|repo| repo.path != path);
        self.session.forget_repo(path);
        self.drop_empty_categories();
    }

    /// Puts the repos at `paths` into a new category named `Unnamed <n>`; the categories they leave
    /// and that stay empty are forgotten. The category takes the place of the last of `paths`.
    fn create_category(&mut self, paths: &[String]) -> Result<Category, AppError> {
        let Some(last) = paths.last() else {
            return Err(AppError::Invalid("Select a repository to group.".into()));
        };
        let position = self.repos[self.repo_index(last)?].position;
        let indexes = paths
            .iter()
            .map(|path| self.repo_index(path))
            .collect::<Result<Vec<_>, _>>()?;
        let category = Category {
            id: self
                .categories
                .iter()
                .map(|category| category.id)
                .max()
                .map_or(1, |max| max + 1),
            name: self.next_unnamed(),
            collapsed: false,
            position,
        };
        for index in indexes {
            self.repos[index].category = Some(category.id);
        }
        self.categories.push(category.clone());
        self.drop_empty_categories();
        Ok(category)
    }

    /// Moves the repo at `path` into the category `category`, or out of any category for `None`.
    fn set_repo_category(&mut self, path: &str, category: Option<u32>) -> Result<(), AppError> {
        let index = self.repo_index(path)?;
        category.map(|id| self.category_index(id)).transpose()?;
        self.repos[index].category = category;
        self.drop_empty_categories();
        Ok(())
    }

    /// Gives the sidebar the order and the category members of `items`. An entry that `items` does
    /// not hold loses its place, so it goes after the others.
    fn arrange(&mut self, items: &[SidebarItem]) -> Result<(), AppError> {
        for repo in &mut self.repos {
            repo.position = None;
        }
        for category in &mut self.categories {
            category.position = None;
        }
        let mut positions = 0..;
        for item in items {
            match item {
                SidebarItem::Repo { path } => self.place_repo(path, None, positions.next())?,
                SidebarItem::Category { id, repos } => {
                    let index = self.category_index(*id)?;
                    self.categories[index].position = positions.next();
                    for path in repos {
                        self.place_repo(path, Some(*id), positions.next())?;
                    }
                }
            }
        }
        self.drop_empty_categories();
        Ok(())
    }

    fn place_repo(
        &mut self,
        path: &str,
        category: Option<u32>,
        position: Option<u32>,
    ) -> Result<(), AppError> {
        let index = self.repo_index(path)?;
        self.repos[index].category = category;
        self.repos[index].position = position;
        Ok(())
    }

    /// Gives the category `id` the trimmed `name`.
    fn rename_category(&mut self, id: u32, name: &str) -> Result<(), AppError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::Invalid("Set a name for the category.".into()));
        }
        let index = self.category_index(id)?;
        self.categories[index].name = name.to_string();
        Ok(())
    }

    fn set_collapsed(&mut self, id: u32, collapsed: bool) -> Result<(), AppError> {
        let index = self.category_index(id)?;
        self.categories[index].collapsed = collapsed;
        Ok(())
    }

    /// `Unnamed <n>` with `n` one above the highest number among the current `Unnamed <number>` names.
    fn next_unnamed(&self) -> String {
        let highest = self
            .categories
            .iter()
            .filter_map(|category| {
                category
                    .name
                    .strip_prefix(UNNAMED_PREFIX)?
                    .parse::<u32>()
                    .ok()
            })
            .max()
            .unwrap_or(0);
        format!("{UNNAMED_PREFIX}{}", highest.saturating_add(1))
    }

    /// A category exists only while a repo is in it.
    fn drop_empty_categories(&mut self) {
        let repos = &self.repos;
        self.categories
            .retain(|category| repos.iter().any(|repo| repo.category == Some(category.id)));
    }

    /// The data to name the category `id`; `None` when the user turned AI names off.
    fn category_naming(&self, id: u32) -> Result<Option<CategoryNaming>, AppError> {
        if !self.general.ai_category_names {
            return Ok(None);
        }
        let index = self.category_index(id)?;
        let members: Vec<&RepoEntry> = self
            .repos
            .iter()
            .filter(|repo| repo.category == Some(id))
            .collect();
        Ok(Some(CategoryNaming {
            name: self.categories[index].name.clone(),
            paths: members.iter().map(|repo| repo.path.clone()).collect(),
            repo_names: members.iter().map(|repo| repo.display_name()).collect(),
        }))
    }

    /// Names the category `id` `ai_name` and returns true, unless the answer is late: the user renamed
    /// the category, or none of the repos sent to the LLM is in category `id` any more (which can be
    /// a new category that reuses the id).
    fn apply_ai_name(&mut self, id: u32, naming: &CategoryNaming, ai_name: &str) -> bool {
        let holds_a_named_repo = self
            .repos
            .iter()
            .any(|repo| repo.category == Some(id) && naming.paths.contains(&repo.path));
        let Some(category) = self
            .categories
            .iter_mut()
            .find(|category| category.id == id)
        else {
            return false;
        };
        if !holds_a_named_repo || category.name != naming.name {
            return false;
        }
        category.name = ai_name.to_string();
        true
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

    fn category_index(&self, id: u32) -> Result<usize, AppError> {
        self.categories
            .iter()
            .position(|category| category.id == id)
            .ok_or_else(|| AppError::Invalid("This category no longer exists.".into()))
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

    fn into_config(mut self, id: u32) -> Result<NamedConfig, AppError> {
        let index = self.index_of(id)?;
        Ok(self.configs.swap_remove(index))
    }

    fn into_role_config(self, role: ModelRole) -> Result<NamedConfig, AppError> {
        let id = self.roles.get(role).ok_or_else(|| {
            AppError::Invalid(format!(
                "Select the {} configuration in Settings, LLM setup.",
                role.label()
            ))
        })?;
        self.into_config(id)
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
    roles: ModelRoles,
    configs: Vec<ConfigView>,
    sidebar_width: Option<u32>,
    general: General,
    confirmations: Confirmations,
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

fn complete_config(config: NamedConfig) -> Result<LlmConfig, AppError> {
    let api_key = read_api_key(&key_user(config.id))?.unwrap_or_default();
    require_complete(config.provider, config.settings, api_key)
}

/// The complete configuration of `role`.
pub(crate) fn load_llm_config(app: &AppHandle, role: ModelRole) -> Result<LlmConfig, AppError> {
    complete_config(read_settings(&settings_path(app)?)?.into_role_config(role)?)
}

/// The complete configuration `id`, whatever its roles.
pub(crate) fn load_llm_config_by_id(app: &AppHandle, id: u32) -> Result<LlmConfig, AppError> {
    complete_config(read_settings(&settings_path(app)?)?.into_config(id)?)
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
        roles: file.roles,
        configs,
        sidebar_width: file.sidebar_width,
        general: file.general,
        confirmations: file.confirmations,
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
pub fn list_repos(app: AppHandle) -> Result<ReposView, AppError> {
    let file = read_settings(&settings_path(&app)?)?;
    Ok(ReposView {
        repos: file.repos.iter().map(RepoView::from).collect(),
        categories: file.categories,
    })
}

/// Reads the settings file, applies `change` and writes the file back, all under the lock. Nothing
/// is written when `change` fails.
fn edit_settings<T>(
    app: &AppHandle,
    change: impl FnOnce(&mut SettingsFile) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let path = settings_path(app)?;
    let _lock = lock_settings();
    let mut file = read_settings(&path)?;
    let result = change(&mut file)?;
    write_settings(&path, &file)?;
    Ok(result)
}

/// Puts the repos at `paths` into a new category, named `Unnamed <n>`.
#[tauri::command]
pub fn create_category(app: AppHandle, paths: Vec<String>) -> Result<Category, AppError> {
    edit_settings(&app, |file| file.create_category(&paths))
}

/// Moves a repo into a category, or out of its category for `None`.
#[tauri::command]
pub fn set_repo_category(
    app: AppHandle,
    path: String,
    category: Option<u32>,
) -> Result<(), AppError> {
    edit_settings(&app, |file| file.set_repo_category(&path, category))
}

/// Saves the order of the sidebar, with the members of each category.
#[tauri::command]
pub fn arrange_sidebar(app: AppHandle, items: Vec<SidebarItem>) -> Result<(), AppError> {
    edit_settings(&app, |file| file.arrange(&items))
}

#[tauri::command]
pub fn rename_category(app: AppHandle, id: u32, name: String) -> Result<(), AppError> {
    edit_settings(&app, |file| file.rename_category(id, &name))
}

#[tauri::command]
pub fn set_category_collapsed(app: AppHandle, id: u32, collapsed: bool) -> Result<(), AppError> {
    edit_settings(&app, |file| file.set_collapsed(id, collapsed))
}

#[tauri::command]
pub fn save_general_settings(app: AppHandle, general: General) -> Result<(), AppError> {
    edit_settings(&app, |file| {
        file.general = general;
        Ok(())
    })
}

/// Saves whether the app asks the question `id`.
#[tauri::command]
pub fn save_confirmation(app: AppHandle, id: ConfirmationId, ask: bool) -> Result<(), AppError> {
    edit_settings(&app, |file| {
        file.confirmations.set(id, ask);
        Ok(())
    })
}

/// Whether the settings file `path` turns the AI suggestion of overview files on.
pub(crate) fn read_ai_doc_suggestions(path: &Path) -> Result<bool, AppError> {
    Ok(read_settings(path)?.general.ai_doc_suggestions)
}

/// The naming data of the category `id` from the settings file `path`; `None` when AI names are off.
pub(crate) fn read_category_naming(
    path: &Path,
    id: u32,
) -> Result<Option<CategoryNaming>, AppError> {
    read_settings(path)?.category_naming(id)
}

/// Saves `ai_name` as the name of the category `id` unless it is late (see `apply_ai_name`);
/// returns whether it was saved.
pub(crate) fn save_category_ai_name(
    path: &Path,
    id: u32,
    naming: &CategoryNaming,
    ai_name: &str,
) -> Result<bool, AppError> {
    let _lock = lock_settings();
    let mut file = read_settings(path)?;
    if !file.apply_ai_name(id, naming, ai_name) {
        return Ok(false);
    }
    write_settings(path, &file)?;
    Ok(true)
}

/// Removes a repo from the register and from the session. The folder and its `.code-probe` stay.
#[tauri::command]
pub fn remove_repo(app: AppHandle, path: String) -> Result<(), AppError> {
    edit_settings(&app, |file| {
        file.remove_repo(&path);
        Ok(())
    })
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
    run_blocking_as("relocating did not finish", move || {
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
    edit_settings(&app, |file| {
        file.session = ui;
        Ok(())
    })
}

pub(crate) fn load_window_state(app: &AppHandle) -> Result<Option<WindowState>, AppError> {
    Ok(read_settings(&settings_path(app)?)?.window)
}

pub(crate) fn save_window_state(app: &AppHandle, state: WindowState) -> Result<(), AppError> {
    edit_settings(app, |file| {
        file.window = Some(state);
        Ok(())
    })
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
    edit_settings(&app, |file| {
        file.update_repo(RepoEntry {
            path,
            name,
            icon,
            color,
            identity: None, // kept by `update_repo`
            category: None, // kept by `update_repo`
            position: None, // kept by `update_repo`
        })
    })
}

/// Saves the sidebar width in pixels, kept between `MIN_SIDEBAR_WIDTH` and `MAX_SIDEBAR_WIDTH`.
#[tauri::command]
pub fn save_sidebar_width(app: AppHandle, width: u32) -> Result<(), AppError> {
    edit_settings(&app, |file| {
        file.sidebar_width = Some(width.clamp(MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH));
        Ok(())
    })
}

/// Saves `config` under `id`, or as a new configuration when `id` is `None`, gives it the roles that
/// have no configuration yet and returns its id. `api_key` goes to the key of that configuration: `None` keeps it, `""` deletes
/// it, other text replaces it.
#[tauri::command]
pub fn save_config(
    app: AppHandle,
    id: Option<u32>,
    config: ConfigDraft,
    api_key: Option<String>,
) -> Result<u32, AppError> {
    let draft = ConfigDraft {
        settings: config.settings.normalized(),
        ..config
    };
    validate_base_url(draft.provider, &draft.settings)?;
    let api_key = api_key.as_deref().map(str::trim);
    // An unreadable file holds the other configurations too, so it is never overwritten.
    edit_settings(&app, |file| {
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
        Ok(id)
    })
}

/// Adds a copy of the configuration `id`, without its API key and roles, and returns the new id.
#[tauri::command]
pub fn clone_config(app: AppHandle, id: u32) -> Result<u32, AppError> {
    edit_settings(&app, |file| {
        let new_id = file.clone_config(id)?;
        // A reused id can still own a stale credential store entry.
        apply_api_key_change(&key_user(new_id), Some(""))?;
        Ok(new_id)
    })
}

/// Makes the configuration `id` the one of `role`.
#[tauri::command]
pub fn set_model_role(app: AppHandle, role: ModelRole, id: u32) -> Result<(), AppError> {
    edit_settings(&app, |file| file.set_role(role, id))
}

/// Deletes the stored key and the configuration `id`; a missing key is not an error.
#[tauri::command]
pub fn remove_config(app: AppHandle, id: u32) -> Result<(), AppError> {
    edit_settings(&app, |file| {
        file.remove(id)?;
        apply_api_key_change(&key_user(id), Some(""))
    })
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
}
