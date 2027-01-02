//! App settings: one file, `settings.json`, in the app data folder, with one section per need. A new need
//! adds a section, never a new file. Sections today: the LLM configurations (provider, base URL, model,
//! effort) with the ids of the Core and Helper ones (several configurations may share a provider), the sidebar
//! width, the register of opened repos with their style and category, the repo categories, the general
//! options, the confirmations the user can turn off, the UI session and the window geometry.
//! API keys live only in the OS credential store, one entry per configuration: they are never written
//! to a file, logged, returned to the frontend or put into an error text.

#[cfg(test)]
mod tests;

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
use crate::ops::{run_blocking, run_blocking_as};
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

/// Held during each read-modify-write of the file: `open_repo` and the commands write from blocking
/// tasks that can run at the same time. A panic under the lock leaves the file intact, so poison is ignored.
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
pub(crate) async fn load_llm_config(
    app: &AppHandle,
    role: ModelRole,
) -> Result<LlmConfig, AppError> {
    let path = settings_path(app)?;
    run_blocking(move || complete_config(read_settings(&path)?.into_role_config(role)?)).await
}

/// The complete configuration `id`, whatever its roles.
pub(crate) async fn load_llm_config_by_id(app: &AppHandle, id: u32) -> Result<LlmConfig, AppError> {
    let path = settings_path(app)?;
    run_blocking(move || complete_config(read_settings(&path)?.into_config(id)?)).await
}

/// The Helper configuration; `None` when none is usable, so the small task is left out.
pub(crate) async fn load_helper_config(app: &AppHandle) -> Result<Option<LlmConfig>, AppError> {
    optional_config(load_llm_config(app, ModelRole::Helper).await)
}

/// `Invalid` says that the user has not set up a usable configuration; other errors stay errors.
fn optional_config(loaded: Result<LlmConfig, AppError>) -> Result<Option<LlmConfig>, AppError> {
    match loaded {
        Ok(config) => Ok(Some(config)),
        Err(AppError::Invalid(_)) => Ok(None),
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn get_settings(app: AppHandle) -> Result<SettingsView, AppError> {
    let path = settings_path(&app)?;
    run_blocking(move || settings_view(&path)).await
}

fn settings_view(path: &Path) -> Result<SettingsView, AppError> {
    let file = read_settings(path)?;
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
/// `identity` is its git identity (see `RepoEntry`). Without `add`, only a registered repo changes.
pub(crate) fn register_repo(
    path: &Path,
    repo: &str,
    identity: Option<String>,
    add: bool,
) -> Result<(), AppError> {
    let _lock = lock_settings();
    let mut file = read_settings(path)?;
    let known = file.repos.iter().any(|entry| entry.path == repo);
    if !(add || known) || !file.register(repo, identity) {
        return Ok(());
    }
    write_settings(path, &file)
}

#[tauri::command]
pub async fn list_repos(app: AppHandle) -> Result<ReposView, AppError> {
    let path = settings_path(&app)?;
    run_blocking(move || {
        let file = read_settings(&path)?;
        Ok(ReposView {
            repos: file.repos.iter().map(RepoView::from).collect(),
            categories: file.categories,
        })
    })
    .await
}

/// Reads the settings file `path`, applies `change` and writes the file back, all under the lock.
/// Nothing is written when `change` fails. Blocks: it waits for the lock and for the disk.
fn edit_settings_file<T>(
    path: &Path,
    change: impl FnOnce(&mut SettingsFile) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let _lock = lock_settings();
    let mut file = read_settings(path)?;
    let result = change(&mut file)?;
    write_settings(path, &file)?;
    Ok(result)
}

/// `edit_settings_file` on the settings file of the app, off the main thread and the async runtime.
async fn edit_settings<T: Send + 'static>(
    app: &AppHandle,
    change: impl FnOnce(&mut SettingsFile) -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let path = settings_path(app)?;
    run_blocking(move || edit_settings_file(&path, change)).await
}

/// Puts the repos at `paths` into a new category, named `Unnamed <n>`.
#[tauri::command]
pub async fn create_category(app: AppHandle, paths: Vec<String>) -> Result<Category, AppError> {
    edit_settings(&app, move |file| file.create_category(&paths)).await
}

/// Moves a repo into a category, or out of its category for `None`.
#[tauri::command]
pub async fn set_repo_category(
    app: AppHandle,
    path: String,
    category: Option<u32>,
) -> Result<(), AppError> {
    edit_settings(&app, move |file| file.set_repo_category(&path, category)).await
}

/// Saves the order of the sidebar, with the members of each category.
#[tauri::command]
pub async fn arrange_sidebar(app: AppHandle, items: Vec<SidebarItem>) -> Result<(), AppError> {
    edit_settings(&app, move |file| file.arrange(&items)).await
}

#[tauri::command]
pub async fn rename_category(app: AppHandle, id: u32, name: String) -> Result<(), AppError> {
    edit_settings(&app, move |file| file.rename_category(id, &name)).await
}

#[tauri::command]
pub async fn set_category_collapsed(
    app: AppHandle,
    id: u32,
    collapsed: bool,
) -> Result<(), AppError> {
    edit_settings(&app, move |file| file.set_collapsed(id, collapsed)).await
}

#[tauri::command]
pub async fn save_general_settings(app: AppHandle, general: General) -> Result<(), AppError> {
    edit_settings(&app, move |file| {
        file.general = general;
        Ok(())
    })
    .await
}

/// Saves whether the app asks the question `id`.
#[tauri::command]
pub async fn save_confirmation(
    app: AppHandle,
    id: ConfirmationId,
    ask: bool,
) -> Result<(), AppError> {
    edit_settings(&app, move |file| {
        file.confirmations.set(id, ask);
        Ok(())
    })
    .await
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
pub async fn remove_repo(app: AppHandle, path: String) -> Result<(), AppError> {
    edit_settings(&app, move |file| {
        file.remove_repo(&path);
        Ok(())
    })
    .await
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
pub async fn load_session(app: AppHandle) -> Result<SessionUi, AppError> {
    let path = settings_path(&app)?;
    run_blocking(move || Ok(read_settings(&path)?.session)).await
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
pub async fn save_session(app: AppHandle, mut ui: SessionUi) -> Result<(), AppError> {
    clamp_session(&mut ui);
    edit_settings(&app, move |file| {
        file.session = ui;
        Ok(())
    })
    .await
}

pub(crate) fn load_window_state(app: &AppHandle) -> Result<Option<WindowState>, AppError> {
    Ok(read_settings(&settings_path(app)?)?.window)
}

pub(crate) fn save_window_state(app: &AppHandle, state: WindowState) -> Result<(), AppError> {
    edit_settings_file(&settings_path(app)?, |file| {
        file.window = Some(state);
        Ok(())
    })
}

/// Sets the style of a registered repo; a blank `name` means "show the folder name".
#[tauri::command]
pub async fn update_repo(
    app: AppHandle,
    path: String,
    name: Option<String>,
    icon: Option<String>,
    color: Option<String>,
) -> Result<(), AppError> {
    let name = name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());
    edit_settings(&app, move |file| {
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
    .await
}

/// Saves the sidebar width in pixels, kept between `MIN_SIDEBAR_WIDTH` and `MAX_SIDEBAR_WIDTH`.
#[tauri::command]
pub async fn save_sidebar_width(app: AppHandle, width: u32) -> Result<(), AppError> {
    edit_settings(&app, move |file| {
        file.sidebar_width = Some(width.clamp(MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH));
        Ok(())
    })
    .await
}

/// Saves `config` under `id`, or as a new configuration when `id` is `None`, gives it the roles that
/// have no configuration yet and returns its id. `api_key` goes to the key of that configuration: `None` keeps it, `""` deletes
/// it, other text replaces it.
#[tauri::command]
pub async fn save_config(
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
    let api_key = api_key.map(|key| key.trim().to_string());
    // An unreadable file holds the other configurations too, so it is never overwritten.
    edit_settings(&app, move |file| {
        let api_key = api_key.as_deref();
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
    .await
}

/// Adds a copy of the configuration `id`, without its API key and roles, and returns the new id.
#[tauri::command]
pub async fn clone_config(app: AppHandle, id: u32) -> Result<u32, AppError> {
    edit_settings(&app, move |file| {
        let new_id = file.clone_config(id)?;
        // A reused id can still own a stale credential store entry.
        apply_api_key_change(&key_user(new_id), Some(""))?;
        Ok(new_id)
    })
    .await
}

/// Makes the configuration `id` the one of `role`.
#[tauri::command]
pub async fn set_model_role(app: AppHandle, role: ModelRole, id: u32) -> Result<(), AppError> {
    edit_settings(&app, move |file| file.set_role(role, id)).await
}

/// Deletes the stored key and the configuration `id`; a missing key is not an error.
#[tauri::command]
pub async fn remove_config(app: AppHandle, id: u32) -> Result<(), AppError> {
    edit_settings(&app, move |file| {
        file.remove(id)?;
        apply_api_key_change(&key_user(id), Some(""))
    })
    .await
}
