#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::num::NonZero;
use std::path::Path;
use std::thread;

use ignore::{DirEntry, WalkBuilder};
use serde::Serialize;
use toml::{Table, Value as TomlValue};

use crate::agent_context::AgentFile;
use crate::error::AppError;
use crate::generated::is_generated;
use crate::parse::{Dialect, ancestor_dirs, go, parent_dir};

/// Skipped by name. `bin`, `obj`, `target` and `vendor` are build output only next to a manifest
/// of their tool chain; see `is_build_output_dir`. `wailsjs` holds the runtime library and the Go
/// bindings that Wails generates; repos often commit it.
const SKIPPED_DIRS: [&str; 14] = [
    "node_modules",
    ".venv",
    "dist",
    ".code-probe",
    "__pycache__",
    "wailsjs",
    "bower_components",
    "jspm_packages",
    "storybook-static",
    "lcov-report",
    "htmlcov",
    "site-packages",
    "__pypackages__",
    "_vendor",
];
/// A folder that holds one of these is tool output, whatever its name: a Python environment
/// (`venv`, `virtualenv`, `uv`), a Conda environment, a crate from `cargo vendor`.
const TOOL_OUTPUT_MARKERS: [&str; 3] = ["pyvenv.cfg", "conda-meta", ".cargo-checksum.json"];
/// Hidden folders at the repo root that the doc walk enters; the project walk never does.
pub(crate) const HIDDEN_DOC_DIRS: [&str; 3] = [".github", ".agent-files", ".cursor"];
/// Hidden folders whose files are all suggested, unless they are stubs.
const AGENT_DIRS: [&str; 2] = [".agent-files", ".cursor"];
const DOC_EXTENSIONS: [&str; 5] = ["md", "mdx", "markdown", "rst", "adoc"];
/// A `.txt` file is a doc only with one of these names, so `requirements.txt` is not.
const TEXT_DOC_NAMES: [&str; 10] = [
    "README",
    "NOTES",
    "ABOUT",
    "OVERVIEW",
    "ARCHITECTURE",
    "DESIGN",
    "INTENT",
    "SPEC",
    "CHANGELOG",
    "LICENSE",
];
/// A doc whose name holds one of these words is suggested at any depth, except below `.github` or
/// a folder of `FIXTURE_FOLDERS`, which also covers every sample project.
const DESIGN_DOC_WORDS: [&str; 8] = [
    "architecture",
    "spec",
    "specification",
    "overview",
    "design",
    "intent",
    "requirements",
    "prd",
];
/// Suggested at the repo root and at a project root.
const AGENT_DOC_NAMES: [&str; 2] = ["AGENTS", "CLAUDE"];
/// A smaller doc is a stub, such as a `CLAUDE.md` that only holds `@AGENTS.md`: never suggested.
pub(crate) const MIN_SUGGESTED_BYTES: u64 = 200;
const MAX_MANIFEST_BYTES: u64 = 1_000_000;
/// Language, dependency name, display name, kind. The kind is `Frontend`, `Backend`, `Desktop`,
/// `Fullstack` or `Cli`. Python names are normalised (lowercase, `-`); Go names are module paths
/// without the major-version suffix; for .NET the "dependency" is a text marker of the project file.
type Framework = (Language, &'static str, &'static str, Role);
// One line per entry reads as a table; rustfmt would split the long ones over six lines.
#[rustfmt::skip]
const FRAMEWORKS: &[Framework] = &[
    (Language::Typescript, "react", "React", Role::Frontend),
    (Language::Typescript, "vue", "Vue", Role::Frontend),
    (Language::Typescript, "svelte", "Svelte", Role::Frontend),
    (Language::Typescript, "@angular/core", "Angular", Role::Frontend),
    (Language::Typescript, "next", "Next.js", Role::Fullstack),
    (Language::Typescript, "nuxt", "Nuxt", Role::Fullstack),
    (Language::Typescript, "@sveltejs/kit", "SvelteKit", Role::Fullstack),
    (Language::Typescript, "@remix-run/react", "Remix", Role::Fullstack),
    (Language::Typescript, "express", "Express", Role::Backend),
    (Language::Typescript, "fastify", "Fastify", Role::Backend),
    (Language::Typescript, "@nestjs/core", "NestJS", Role::Backend),
    (Language::Typescript, "hono", "Hono", Role::Backend),
    (Language::Typescript, "koa", "Koa", Role::Backend),
    (Language::Typescript, "@tauri-apps/api", "Tauri", Role::Desktop),
    (Language::Typescript, "electron", "Electron", Role::Desktop),
    (Language::Typescript, "commander", "Commander", Role::Cli),
    (Language::Typescript, "yargs", "Yargs", Role::Cli),
    (Language::Python, "fastapi", "FastAPI", Role::Backend),
    (Language::Python, "flask", "Flask", Role::Backend),
    (Language::Python, "django", "Django", Role::Backend),
    (Language::Python, "click", "Click", Role::Cli),
    (Language::Python, "typer", "Typer", Role::Cli),
    (Language::Rust, "leptos", "Leptos", Role::Frontend),
    (Language::Rust, "yew", "Yew", Role::Frontend),
    (Language::Rust, "dioxus", "Dioxus", Role::Frontend),
    (Language::Rust, "sycamore", "Sycamore", Role::Frontend),
    (Language::Rust, "axum", "Axum", Role::Backend),
    (Language::Rust, "actix-web", "Actix Web", Role::Backend),
    (Language::Rust, "rocket", "Rocket", Role::Backend),
    (Language::Rust, "warp", "Warp", Role::Backend),
    (Language::Rust, "poem", "Poem", Role::Backend),
    (Language::Rust, "tonic", "Tonic", Role::Backend),
    (Language::Rust, "tauri", "Tauri", Role::Desktop),
    (Language::Rust, "clap", "Clap", Role::Cli),
    (Language::Go, "github.com/gin-gonic/gin", "Gin", Role::Backend),
    (Language::Go, "github.com/labstack/echo", "Echo", Role::Backend),
    (Language::Go, "github.com/gofiber/fiber", "Fiber", Role::Backend),
    (Language::Go, "github.com/go-chi/chi", "Chi", Role::Backend),
    (Language::Go, "google.golang.org/grpc", "gRPC", Role::Backend),
    (Language::Go, "github.com/spf13/cobra", "Cobra", Role::Cli),
    (Language::Go, "github.com/urfave/cli", "urfave/cli", Role::Cli),
    (Language::Go, "github.com/wailsapp/wails", "Wails", Role::Desktop),
    (Language::Go, "fyne.io/fyne", "Fyne", Role::Desktop),
    (Language::Dotnet, "Microsoft.NET.Sdk.BlazorWebAssembly\"", "Blazor WebAssembly", Role::Frontend),
    (Language::Dotnet, "Microsoft.NET.Sdk.Web\"", "ASP.NET Core", Role::Backend),
    (Language::Dotnet, "Microsoft.NET.Sdk.Worker\"", "Worker Service", Role::Backend),
    (Language::Dotnet, "<UseWPF>true", "WPF", Role::Desktop),
    (Language::Dotnet, "<UseWindowsForms>true", "Windows Forms", Role::Desktop),
    (Language::Dotnet, "<UseMaui>true", ".NET MAUI", Role::Desktop),
];
/// A manifest folder with one of these path segments (any case) holds sample code, not a product.
pub(crate) const FIXTURE_FOLDERS: [&str; 5] = [
    "fixtures",
    "__fixtures__",
    "testdata",
    "examples",
    "samples",
];
/// A source file below one of these (any case) is test data: only a manifest inside the folder
/// owns it.
const TEST_DATA_FOLDERS: [&str; 3] = ["fixtures", "__fixtures__", "testdata"];
const TEST_FOLDERS: [&str; 3] = ["test", "tests", "e2e"];
const TEST_FOLDER_SUFFIXES: [&str; 6] = [".tests", ".test", "-tests", "-test", "_tests", "_test"];
const DOTNET_TEST_MARKERS: [&str; 3] = [
    "Microsoft.NET.Test.Sdk",
    "MSTest.Sdk",
    "<IsTestProject>true",
];
const OTHER_PROJECT_ID: &str = "(other)";
const OTHER_PROJECT_NAME: &str = "(other files)";
const TEST_DATA_PROJECT_ID: &str = "(test-data)";
const TEST_DATA_PROJECT_NAME: &str = "(test data)";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Python,
    Dotnet,
    Typescript,
    Rust,
    Go,
    Other,
}

impl From<Dialect> for Language {
    fn from(dialect: Dialect) -> Self {
        match dialect {
            Dialect::Python => Self::Python,
            Dialect::CSharp => Self::Dotnet,
            Dialect::TypeScript | Dialect::Tsx | Dialect::JavaScript => Self::Typescript,
            Dialect::Rust => Self::Rust,
            Dialect::Go => Self::Go,
        }
    }
}

/// Read from the manifest content; `Fixture` and `Test` also from the folder name; `Unknown` when
/// the signals are absent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Backend,
    Frontend,
    Desktop,
    /// A framework that serves page and API, or both frontend and backend dependencies.
    Fullstack,
    Library,
    Cli,
    Fixture,
    Test,
    Unknown,
}

/// All paths are relative to the repo root and use forward slashes.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub language: Language,
    /// `language` first, then every other language with at least a fifth of the files, most files first.
    pub languages: Vec<Language>,
    pub role: Role,
    /// Display names of the known frameworks in the manifest, sorted and unique.
    pub frameworks: Vec<String>,
    /// Project folder; empty for the repo root.
    pub root: String,
    /// Source files owned by this project, sorted.
    pub files: Vec<String>,
    /// Sample code or test data next to a real project: listed, never analyzed.
    pub sample: bool,
}

/// A documentation file the user can pick for the repo overview.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocFile {
    /// Relative to the repo root, forward slashes.
    pub path: String,
    pub size: u64,
    /// Pre-checked in the overview dialog.
    pub suggested: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub root: String,
    pub name: String,
    /// The HEAD commit at the scan; `None` without git or before the first commit. Filled by
    /// `store::open_repo`; `scan_repo` leaves it `None`.
    pub commit: Option<String>,
    pub projects: Vec<Project>,
    /// Suggested first in priority order (see `suggestion_rank`), then by folder depth, then by
    /// path.
    pub docs: Vec<DocFile>,
    /// The files that direct AI coding agents, in display order. Filled by `store::open_repo`;
    /// `scan_repo` leaves it empty.
    pub agent_context: Vec<AgentFile>,
}

struct Manifest {
    id: String,
    name: String,
    dir: String,
    language: Language,
    detection: Detection,
    /// Lower wins when one folder holds several manifests of one language.
    priority: u8,
}

impl Manifest {
    fn new(
        path: String,
        file_name: &str,
        language: Language,
        priority: u8,
        repo_name: &str,
        text: &str,
    ) -> Self {
        let dir = manifest_dir(&path, file_name).to_string();
        let detection = detect_stack(file_name, &dir, language, text);
        let name = declared_name(file_name, text).unwrap_or_else(|| {
            match file_name.strip_suffix(".csproj") {
                Some(stem) => stem.to_string(),
                None if dir.is_empty() => repo_name.to_string(),
                None => dir.rsplit('/').next().unwrap_or(&dir).to_string(),
            }
        });
        Manifest {
            id: path,
            name,
            dir,
            language,
            detection,
            priority,
        }
    }

    fn into_project(self, sources: Vec<SourceFile>) -> Project {
        Project {
            id: self.id,
            name: self.name,
            language: self.language,
            languages: project_languages(self.language, &sources),
            role: self.detection.role,
            frameworks: self.detection.frameworks,
            root: self.dir,
            files: sources.into_iter().map(|source| source.path).collect(),
            sample: false,
        }
    }
}

struct SourceFile {
    path: String,
    language: Language,
}

struct Walked {
    manifests: Vec<Manifest>,
    sources: Vec<SourceFile>,
    docs: Vec<DocFile>,
}

pub fn scan_repo(root: &Path) -> Result<Repo, AppError> {
    if !root.is_dir() {
        return Err(AppError::Invalid(format!(
            "cannot open repo: {} is not a directory",
            root.display()
        )));
    }
    let name = root
        .file_name()
        .map_or_else(|| root.to_string_lossy(), |n| n.to_string_lossy())
        .into_owned();
    let mut walked = walk_repo(root, &name);
    walked.docs.extend(walk_hidden_docs(root));
    let projects = group_into_projects(walked.manifests, walked.sources);
    rank_docs(&mut walked.docs, &projects);
    Ok(Repo {
        root: root.to_string_lossy().into_owned(),
        commit: None,
        projects,
        docs: walked.docs,
        agent_context: Vec::new(),
        name,
    })
}

impl Repo {
    /// The project `id`, to analyze: an unknown or a sample project is an error.
    pub(crate) fn into_project(self, id: &str) -> Result<Project, AppError> {
        let project = self
            .projects
            .into_iter()
            .find(|project| project.id == id)
            .ok_or_else(|| AppError::Invalid(format!("Project not found: {id}")))?;
        if project.sample {
            return Err(AppError::Invalid(format!(
                "Sample projects cannot be analyzed: {id}"
            )));
        }
        Ok(project)
    }
}

/// The one guard of the commands that analyze a project: scans the repo for `project_id`.
pub(crate) fn find_project(repo: &Path, project_id: &str) -> Result<Project, AppError> {
    scan_repo(repo)?.into_project(project_id)
}

pub(crate) fn is_skipped_dir(entry: &DirEntry) -> bool {
    entry.file_type().is_some_and(|t| t.is_dir()) && is_skipped_dir_path(entry.path())
}

/// The skip rules for a path known to be a directory.
pub(crate) fn is_skipped_dir_path(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|name| SKIPPED_DIRS.iter().any(|d| name == *d))
        || is_build_output_dir(path)
        || is_aspnet_client_lib(path)
        || TOOL_OUTPUT_MARKERS
            .iter()
            .any(|marker| path.join(marker).exists())
}

/// `wwwroot/lib` holds the client libraries (jQuery, Bootstrap) of the ASP.NET Core templates.
fn is_aspnet_client_lib(path: &Path) -> bool {
    path.file_name().is_some_and(|name| name == "lib")
        && path
            .parent()
            .is_some_and(|parent| parent.ends_with("wwwroot"))
}

fn is_hidden_dir(entry: &DirEntry) -> bool {
    entry.file_type().is_some_and(|t| t.is_dir())
        && entry.file_name().to_string_lossy().starts_with('.')
}

/// The entry filter of a project walk: below the walk root, no hidden and no skipped folder.
pub(crate) fn is_project_entry(entry: &DirEntry) -> bool {
    entry.depth() == 0 || !(is_hidden_dir(entry) || is_skipped_dir(entry))
}

// ponytail: only a `.csproj` (not `.fsproj` or `.vbproj`) marks `bin` and `obj` as .NET output; a
// build output folder next to no manifest is scanned unless `.gitignore` lists it. `vendor` is Go
// output only next to a `go.mod`.
fn is_build_output_dir(path: &Path) -> bool {
    let Some(name) = path.file_name() else {
        return false;
    };
    let manifest_matches: fn(&str) -> bool = if name == "bin" || name == "obj" {
        |file_name| file_name.ends_with(".csproj")
    } else if name == "target" {
        |file_name| file_name == "Cargo.toml"
    } else if name == "vendor" {
        |file_name| file_name == "go.mod"
    } else {
        return false;
    };
    path.parent()
        .and_then(|parent| fs::read_dir(parent).ok())
        .is_some_and(|mut siblings| {
            siblings.any(|sibling| {
                sibling.is_ok_and(|s| manifest_matches(&s.file_name().to_string_lossy()))
            })
        })
}

pub(crate) fn relative_path(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    Some(
        relative
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

/// Honors `.gitignore` but not `.ignore`, and lists hidden files: a repo must not hide
/// source files from the app that a git host shows.
fn walk_repo(root: &Path, repo_name: &str) -> Walked {
    let walker = WalkBuilder::new(root)
        .require_git(false)
        .parents(false)
        .hidden(false)
        .ignore(false)
        .filter_entry(is_project_entry)
        .build();

    let mut walked = Walked {
        manifests: Vec::new(),
        sources: Vec::new(),
        docs: Vec::new(),
    };
    for entry in walker {
        let Ok(entry) = entry else {
            continue;
        };
        if let Some(doc) = doc_file(root, &entry) {
            walked.docs.push(doc);
            continue;
        }
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Some(path) = relative_path(root, entry.path()) else {
            continue;
        };
        let file_name = entry.file_name().to_string_lossy();
        match (
            manifest_kind(&file_name, parent_dir(&path)),
            source_language(&file_name),
        ) {
            (Some((language, priority)), source) => {
                // `setup.py` is both a manifest and a source file.
                let source_file = source.map(|language| SourceFile {
                    path: path.clone(),
                    language,
                });
                let text = read_manifest(entry.path());
                walked.manifests.push(Manifest::new(
                    path, &file_name, language, priority, repo_name, &text,
                ));
                walked.sources.extend(source_file);
            }
            (None, Some(language)) => walked.sources.push(SourceFile { path, language }),
            (None, None) => {}
        }
    }
    drop_generated(root, &mut walked.sources);
    walked
}

/// Reads the headers in parallel: the first open of a file can take milliseconds on Windows.
fn drop_generated(root: &Path, sources: &mut Vec<SourceFile>) {
    let workers = thread::available_parallelism().map_or(1, NonZero::get);
    let chunk_len = sources.len().div_ceil(workers).max(1);
    let mut generated = vec![false; sources.len()];
    thread::scope(|scope| {
        for (files, flags) in sources
            .chunks(chunk_len)
            .zip(generated.chunks_mut(chunk_len))
        {
            scope.spawn(move || {
                for (file, flag) in files.iter().zip(flags) {
                    *flag = is_generated(&root.join(&file.path));
                }
            });
        }
    });
    let mut flags = generated.into_iter();
    sources.retain(|_| flags.next() != Some(true));
}

/// Docs inside the hidden folders of `HIDDEN_DOC_DIRS`. A second walk keeps the project walk
/// unchanged; it starts at the repo root, so the root `.gitignore` applies.
fn walk_hidden_docs(root: &Path) -> Vec<DocFile> {
    WalkBuilder::new(root)
        .require_git(false)
        .parents(false)
        .hidden(false)
        .filter_entry(|entry| match entry.depth() {
            0 => true,
            1 => {
                entry.file_type().is_some_and(|t| t.is_dir())
                    && HIDDEN_DOC_DIRS.iter().any(|d| entry.file_name() == *d)
            }
            _ => !entry.file_name().to_string_lossy().starts_with('.') && !is_skipped_dir(entry),
        })
        .build()
        .filter_map(Result::ok)
        .filter_map(|entry| doc_file(root, &entry))
        .collect()
}

fn doc_file(root: &Path, entry: &DirEntry) -> Option<DocFile> {
    if !entry.file_type().is_some_and(|t| t.is_file())
        || !is_doc(&entry.file_name().to_string_lossy())
    {
        return None;
    }
    Some(DocFile {
        path: relative_path(root, entry.path())?,
        size: entry.metadata().ok()?.len(),
        suggested: false,
    })
}

fn is_doc(file_name: &str) -> bool {
    let Some((stem, extension)) = file_name.rsplit_once('.') else {
        return false;
    };
    DOC_EXTENSIONS
        .iter()
        .any(|e| extension.eq_ignore_ascii_case(e))
        || (extension.eq_ignore_ascii_case("txt")
            && TEXT_DOC_NAMES.iter().any(|n| stem.eq_ignore_ascii_case(n)))
}

/// The priority of a suggested doc, lower is better; `None` for a doc that is not suggested.
/// `project_roots` are the folders of the detected projects.
fn suggestion_rank(doc: &DocFile, project_roots: &[&str]) -> Option<u8> {
    if doc.size < MIN_SUGGESTED_BYTES {
        return None;
    }
    let path = doc.path.as_str();
    let dir = parent_dir(path);
    let file_name = path.rsplit_once('/').map_or(path, |(_, name)| name);
    let stem = file_name
        .rsplit_once('.')
        .map_or(file_name, |(stem, _)| stem);
    let is_readme = stem
        .as_bytes()
        .get(..6)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"README"));
    let is_one_of = |word: &str, names: &[&str]| names.iter().any(|n| word.eq_ignore_ascii_case(n));
    let at_project_root = project_roots.contains(&dir);
    let is_root_readme = is_readme && dir.is_empty();
    let is_design_doc = !path.starts_with(".github/")
        && !has_folder(dir, &FIXTURE_FOLDERS)
        && stem
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| is_one_of(word, &DESIGN_DOC_WORDS));
    if is_root_readme && stem.eq_ignore_ascii_case("README") {
        Some(1)
    } else if is_design_doc {
        Some(2)
    } else if is_readme && !is_root_readme && at_project_root {
        Some(3)
    } else if (dir.is_empty() || at_project_root) && is_one_of(stem, &AGENT_DOC_NAMES) {
        Some(4)
    } else if is_root_readme
        || dir == "docs"
        || path
            .split_once('/')
            .is_some_and(|(top, _)| AGENT_DIRS.contains(&top))
    {
        Some(5)
    } else {
        None
    }
}

fn rank_docs(docs: &mut [DocFile], projects: &[Project]) {
    let roots: Vec<&str> = projects
        .iter()
        .filter(|p| !p.sample)
        .map(|p| p.root.as_str())
        .collect();
    for doc in docs.iter_mut() {
        doc.suggested = suggestion_rank(doc, &roots).is_some();
    }
    let rank = |doc: &DocFile| suggestion_rank(doc, &roots).unwrap_or(u8::MAX);
    let depth = |path: &str| path.matches('/').count();
    docs.sort_by(|a, b| {
        rank(a)
            .cmp(&rank(b))
            .then_with(|| depth(&a.path).cmp(&depth(&b.path)))
            .then_with(|| a.path.cmp(&b.path))
    });
}

// ponytail: a `tsconfig.json` alone is not a manifest: it configures a project, it does not declare one.
// A `go.work` is not a manifest either: it lists modules, and each `go.mod` is a project.
// A `requirements` file is any `requirements-*.txt` or `*.txt` in a folder named `requirements`;
// `constraints.txt` and other names are not read. `requirements.txt` outranks them: they are
// variants of it. A `pyproject.toml` without a dependency list (dynamic dependencies) still beats a
// `requirements.txt` with one, so the project gets no role; only one manifest per folder is read.
// A prose `*.txt` note in a `requirements` folder is not decidable by name and counts as a manifest.
fn manifest_kind(file_name: &str, dir: &str) -> Option<(Language, u8)> {
    match file_name {
        "pyproject.toml" => Some((Language::Python, 0)),
        "setup.py" => Some((Language::Python, 1)),
        "setup.cfg" | "Pipfile" => Some((Language::Python, 2)),
        "requirements.txt" => Some((Language::Python, 3)),
        "package.json" => Some((Language::Typescript, 0)),
        "deno.json" | "deno.jsonc" => Some((Language::Typescript, 1)),
        "Cargo.toml" => Some((Language::Rust, 0)),
        "go.mod" => Some((Language::Go, 0)),
        _ if file_name.ends_with(".csproj") => Some((Language::Dotnet, 0)),
        _ if is_requirements_file(file_name, dir) => Some((Language::Python, 4)),
        _ => None,
    }
}

fn is_requirements_file(file_name: &str, dir: &str) -> bool {
    file_name.ends_with(".txt")
        && (file_name.starts_with("requirements-")
            || dir.rsplit('/').next() == Some("requirements"))
}

/// A `requirements/*.txt` file belongs to the folder that holds `requirements/`, so it owns the
/// sources there; any other manifest belongs to its own folder.
fn manifest_dir<'a>(path: &'a str, file_name: &str) -> &'a str {
    let dir = parent_dir(path);
    if is_requirements_file(file_name, dir) && dir.rsplit('/').next() == Some("requirements") {
        parent_dir(dir)
    } else {
        dir
    }
}

// ponytail: a UTF-16 file (PowerShell 5 `pip freeze >`) is not valid UTF-8, so `read_to_string`
// fails and the manifest text is empty.
fn read_manifest(path: &Path) -> String {
    fs::metadata(path)
        .ok()
        .filter(|m| m.len() <= MAX_MANIFEST_BYTES)
        .and_then(|_| fs::read_to_string(path).ok())
        .unwrap_or_default()
}

// ponytail: only `package.json`, `Cargo.toml`, `pyproject.toml` and `go.mod` declare a name;
// `setup.py` is not run or parsed, so it falls back to the folder name.
fn declared_name(file_name: &str, text: &str) -> Option<String> {
    let name = match file_name {
        "package.json" => serde_json::from_str::<serde_json::Value>(text)
            .ok()?
            .get("name")?
            .as_str()?
            .to_string(),
        "Cargo.toml" => {
            let manifest = text.parse::<Table>().ok()?;
            manifest.get("package")?.get("name")?.as_str()?.to_string()
        }
        "pyproject.toml" => {
            let manifest = text.parse::<Table>().ok()?;
            let project = manifest.get("project").and_then(|table| table.get("name"));
            let poetry = manifest
                .get("tool")
                .and_then(|tool| tool.get("poetry"))
                .and_then(|table| table.get("name"));
            [project, poetry]
                .into_iter()
                .flatten()
                .filter_map(TomlValue::as_str)
                .find(|name| !name.trim().is_empty())?
                .to_string()
        }
        "go.mod" => go_module_name(text)?.to_string(),
        _ => return None,
    };
    Some(name).filter(|name| !name.trim().is_empty())
}

/// Role and frameworks of one manifest.
struct Detection {
    role: Role,
    frameworks: Vec<String>,
}

/// What a manifest declares: parsed where a reader exists, else its text.
enum Declared<'a> {
    Npm(serde_json::Value),
    Names(Vec<String>),
    Text(&'a str),
}

impl<'a> Declared<'a> {
    // ponytail: `setup.py`, `setup.cfg` and `Pipfile` are matched by whole package-name tokens, so
    // `clickhouse-driver` is not `click`; a comment or description that holds the exact name still
    // matches. The .NET project file is matched as plain text.
    fn read(file_name: &str, language: Language, text: &'a str) -> Self {
        match language {
            Language::Typescript => Self::Npm(serde_json::from_str(text).unwrap_or_default()),
            Language::Python if file_name == "pyproject.toml" => {
                Self::Names(pyproject_dependency_names(text))
            }
            Language::Python if file_name.ends_with(".txt") => Self::Names(
                text.trim_start_matches('\u{feff}')
                    .lines()
                    .filter_map(requirement_name)
                    .collect(),
            ),
            Language::Python => Self::Names(python_token_names(text)),
            Language::Rust => Self::Names(cargo_dependency_names(text)),
            Language::Go => Self::Names(go_dependency_names(text)),
            Language::Dotnet | Language::Other => Self::Text(text),
        }
    }

    fn has(&self, dependency: &str) -> bool {
        match self {
            Self::Npm(json) => ["dependencies", "devDependencies"]
                .iter()
                .any(|section| json[*section].get(dependency).is_some()),
            Self::Names(names) => names.iter().any(|name| name == dependency),
            Self::Text(text) => text.contains(dependency),
        }
    }

    /// A `package.json` with a `bin` field installs a command.
    fn has_npm_bin(&self) -> bool {
        matches!(self, Self::Npm(json) if json.get("bin").is_some())
    }
}

fn detect_stack(file_name: &str, dir: &str, language: Language, text: &str) -> Detection {
    let declared = Declared::read(file_name, language, text);
    let known: Vec<(&str, Role)> = FRAMEWORKS
        .iter()
        .filter(|(framework_language, dependency, ..)| {
            *framework_language == language && declared.has(dependency)
        })
        .map(|&(_, _, name, kind)| (name, kind))
        .collect();
    let mut kinds: Vec<Role> = known.iter().map(|&(_, kind)| kind).collect();
    if declared.has_npm_bin() {
        kinds.push(Role::Cli);
    }
    Detection {
        role: detect_role(file_name, dir, text, &kinds),
        frameworks: known
            .iter()
            .map(|&(name, _)| name)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .map(str::to_string)
            .collect(),
    }
}

// ponytail: plain name match, no version or script check. `Desktop` outranks the rest; frontend
// and backend together, or a fullstack framework, give `Fullstack`; `Cli` is the weakest signal.
fn detect_role(file_name: &str, dir: &str, text: &str, kinds: &[Role]) -> Role {
    if has_folder(dir, &FIXTURE_FOLDERS) {
        return Role::Fixture;
    }
    if is_test_project(file_name, dir, text) {
        return Role::Test;
    }
    if is_library_project(file_name, text) {
        return Role::Library;
    }
    let has = |kind| kinds.contains(&kind);
    if has(Role::Desktop) {
        Role::Desktop
    } else if has(Role::Fullstack) || (has(Role::Frontend) && has(Role::Backend)) {
        Role::Fullstack
    } else if has(Role::Frontend) {
        Role::Frontend
    } else if has(Role::Backend) {
        Role::Backend
    } else if has(Role::Cli) {
        Role::Cli
    } else {
        Role::Unknown
    }
}

/// Runtime dependencies of `[dependencies]`, `[workspace.dependencies]` and
/// `[target.*.dependencies]` by package name, so a renamed dependency counts under its real name.
// ponytail: dev and build dependencies are skipped on purpose; an invalid manifest has no names.
fn cargo_dependency_names(text: &str) -> Vec<String> {
    let Ok(manifest) = text.parse::<Table>() else {
        return Vec::new();
    };
    let workspace = manifest
        .get("workspace")
        .and_then(|table| table.get("dependencies"));
    let targets = manifest
        .get("target")
        .and_then(TomlValue::as_table)
        .into_iter()
        .flat_map(Table::values)
        .filter_map(|target| target.get("dependencies"));
    manifest
        .get("dependencies")
        .into_iter()
        .chain(workspace)
        .chain(targets)
        .filter_map(TomlValue::as_table)
        .flat_map(Table::iter)
        .map(|(key, spec)| {
            spec.get("package")
                .and_then(TomlValue::as_str)
                .unwrap_or(key)
                .to_string()
        })
        .collect()
}

/// The last path segment of the `module` line of a `go.mod`, without a major-version suffix.
// ponytail: a `go.mod` without a usable `module` line has no name; it falls back to the folder name.
fn go_module_name(text: &str) -> Option<&str> {
    strip_go_major_version(go::module_path(text)?)
        .rsplit('/')
        .next()
}

/// Module paths of the `require` lines and `require (...)` blocks of a `go.mod`, without the
/// major-version suffix, so `github.com/labstack/echo/v4` is `github.com/labstack/echo`.
// ponytail: `// indirect` requirements are skipped; `replace` and `exclude` are not read; an
// unreadable file has no names.
fn go_dependency_names(text: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut in_require_block = false;
    for line in text.lines().map(str::trim) {
        let requirement = if in_require_block {
            if line.starts_with(')') {
                in_require_block = false;
                continue;
            }
            line
        } else if let Some(rest) = line
            .strip_prefix("require")
            .filter(|rest| rest.starts_with(|c: char| c.is_whitespace() || c == '('))
        {
            let rest = rest.trim_start();
            if rest.starts_with('(') {
                in_require_block = true;
                continue;
            }
            rest
        } else {
            continue;
        };
        let (code, comment) = requirement.split_once("//").unwrap_or((requirement, ""));
        if comment.trim_start().starts_with("indirect") {
            continue;
        }
        if let Some(path) = code.split_whitespace().next() {
            names.push(strip_go_major_version(go::unquote(path)).to_string());
        }
    }
    names
}

/// `example.com/foo/v2` is `example.com/foo`.
fn strip_go_major_version(path: &str) -> &str {
    match path.rsplit_once("/v") {
        Some((base, major)) if !major.is_empty() && major.bytes().all(|b| b.is_ascii_digit()) => {
            base
        }
        _ => path,
    }
}

/// Names from `[project] dependencies`, `[project.optional-dependencies]` and
/// `[tool.poetry.dependencies]`, normalised like `requirement_name`.
// ponytail: dependency groups (PEP 735, Poetry `group.*`) and Poetry extras are not read; an
// invalid file has no names.
fn pyproject_dependency_names(text: &str) -> Vec<String> {
    let Ok(pyproject) = text.parse::<Table>() else {
        return Vec::new();
    };
    let project = pyproject.get("project");
    let optional = project
        .and_then(|table| table.get("optional-dependencies"))
        .and_then(TomlValue::as_table)
        .into_iter()
        .flat_map(Table::values);
    let requirements = project
        .and_then(|table| table.get("dependencies"))
        .into_iter()
        .chain(optional)
        .filter_map(TomlValue::as_array)
        .flatten()
        .filter_map(TomlValue::as_str)
        .filter_map(requirement_name);
    let poetry = pyproject
        .get("tool")
        .and_then(|tool| tool.get("poetry"))
        .and_then(|table| table.get("dependencies"))
        .and_then(TomlValue::as_table)
        .into_iter()
        .flat_map(Table::keys)
        .map(|name| normalize_python_name(name));
    requirements.chain(poetry).collect()
}

/// The package name of a PEP 508 requirement or a `requirements.txt` line; `None` for a comment,
/// an option (`-r other.txt`), a URL or a path.
fn requirement_name(requirement: &str) -> Option<String> {
    let requirement = requirement.trim();
    let end = requirement
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        .unwrap_or(requirement.len());
    let (name, rest) = requirement.split_at(end);
    if !name.starts_with(|c: char| c.is_ascii_alphanumeric()) {
        return None;
    }
    rest.chars()
        .next()
        .is_none_or(|c| c.is_whitespace() || "[<>=!~;(@".contains(c))
        .then(|| normalize_python_name(name))
}

/// Every run of name characters in `text`, normalised like `requirement_name`; a line with `::`
/// is a trove classifier (`Framework :: Django`), not a dependency.
fn python_token_names(text: &str) -> Vec<String> {
    text.lines()
        .filter(|line| !line.contains("::"))
        .flat_map(|line| {
            line.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        })
        .filter(|token| !token.is_empty())
        .map(normalize_python_name)
        .collect()
}

/// PEP 503: lowercase, and each run of `-`, `_` and `.` becomes one `-`.
fn normalize_python_name(name: &str) -> String {
    let mut normalized = String::with_capacity(name.len());
    for c in name.chars() {
        if matches!(c, '-' | '_' | '.') {
            if !normalized.ends_with('-') {
                normalized.push('-');
            }
        } else {
            normalized.push(c.to_ascii_lowercase());
        }
    }
    normalized
}

/// Whether a segment of `dir` is one of `folders`, in any case.
pub(crate) fn has_folder(dir: &str, folders: &[&str]) -> bool {
    dir.split('/').any(|segment| {
        folders
            .iter()
            .any(|folder| segment.eq_ignore_ascii_case(folder))
    })
}

// ponytail: only a .NET project file with an explicit `<OutputType>Library` is a library; for
// Cargo, Go, Python and npm the signal is in the file list (`src/lib.rs` without `src/main.rs`, no
// `package main`), not in the manifest, so they never get `Library`.
fn is_library_project(file_name: &str, text: &str) -> bool {
    file_name.ends_with(".csproj") && text.contains("<OutputType>Library")
}

// ponytail: only .NET has a test marker in the manifest; Go, Python and JS/TS test projects are
// found by folder name, a test-only package elsewhere keeps its dependency role.
fn is_test_project(file_name: &str, dir: &str, text: &str) -> bool {
    let folder = dir.rsplit('/').next().unwrap_or(dir).to_lowercase();
    TEST_FOLDERS.contains(&folder.as_str())
        || TEST_FOLDER_SUFFIXES
            .iter()
            .any(|suffix| folder.ends_with(suffix))
        || (file_name.ends_with(".csproj")
            && DOTNET_TEST_MARKERS
                .iter()
                .any(|marker| text.contains(marker)))
}

/// Extensions with a grammar come from `Dialect`, so scan and parse cannot disagree. `.vue`,
/// `.svelte` and `.razor` have no grammar: they are listed with their stack and parse returns an
/// empty `FileInfo` for them.
fn source_language(file_name: &str) -> Option<Language> {
    match Dialect::from_path(file_name) {
        Some(dialect) => Some(dialect.into()),
        None => match file_name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "vue" | "svelte" => Some(Language::Typescript),
            "razor" => Some(Language::Dotnet),
            _ => None,
        },
    }
}

/// A project exists only if it owns at least one source file.
fn group_into_projects(manifests: Vec<Manifest>, mut sources: Vec<SourceFile>) -> Vec<Project> {
    let mut by_location: BTreeMap<(&str, Language), (usize, &Manifest)> = BTreeMap::new();
    for (index, manifest) in manifests.iter().enumerate() {
        by_location
            .entry((manifest.dir.as_str(), manifest.language))
            .and_modify(|best| {
                if (manifest.priority, &manifest.id) < (best.1.priority, &best.1.id) {
                    *best = (index, manifest);
                }
            })
            .or_insert((index, manifest));
    }

    sources.sort_by(|a, b| a.path.cmp(&b.path));
    let mut sources_by_manifest: BTreeMap<usize, Vec<SourceFile>> = BTreeMap::new();
    let mut test_data = Vec::new();
    let mut other_files = Vec::new();
    for source in sources {
        match nearest_manifest(&by_location, &source) {
            Some(index) => sources_by_manifest.entry(index).or_default().push(source),
            None if has_folder(parent_dir(&source.path), &TEST_DATA_FOLDERS) => {
                test_data.push(source.path);
            }
            None => other_files.push(source.path),
        }
    }

    let mut projects: Vec<Project> = manifests
        .into_iter()
        .enumerate()
        .filter_map(|(index, manifest)| {
            sources_by_manifest
                .remove(&index)
                .map(|sources| manifest.into_project(sources))
        })
        .collect();
    projects.sort_by(|a, b| a.id.cmp(&b.id));
    if !test_data.is_empty() {
        projects.push(loose_project(
            TEST_DATA_PROJECT_ID,
            TEST_DATA_PROJECT_NAME,
            Role::Fixture,
            test_data,
        ));
    }
    if !other_files.is_empty() {
        projects.push(loose_project(
            OTHER_PROJECT_ID,
            OTHER_PROJECT_NAME,
            Role::Unknown,
            other_files,
        ));
    }
    mark_samples(&mut projects);
    projects
}

/// The files that no manifest owns.
fn loose_project(id: &str, name: &str, role: Role, files: Vec<String>) -> Project {
    Project {
        id: id.to_string(),
        name: name.to_string(),
        language: Language::Other,
        languages: vec![Language::Other],
        role,
        frameworks: Vec::new(),
        root: String::new(),
        files,
        sample: false,
    }
}

/// Fixtures are samples only next to a real project; in a repo without one they are the content.
fn mark_samples(projects: &mut [Project]) {
    let has_real_project = projects
        .iter()
        .any(|p| p.role != Role::Fixture && p.id != OTHER_PROJECT_ID);
    for project in projects {
        project.sample = has_real_project && project.role == Role::Fixture;
    }
}

/// `primary` first, then the other languages that own at least a fifth of `sources`, most files
/// first; equal counts keep the `Language` order.
fn project_languages(primary: Language, sources: &[SourceFile]) -> Vec<Language> {
    let mut counts: BTreeMap<Language, usize> = BTreeMap::new();
    for source in sources {
        *counts.entry(source.language).or_default() += 1;
    }
    let mut others: Vec<(Language, usize)> = counts
        .into_iter()
        .filter(|&(language, count)| language != primary && count * 5 >= sources.len())
        .collect();
    others.sort_by_key(|&(_, count)| std::cmp::Reverse(count));
    std::iter::once(primary)
        .chain(others.into_iter().map(|(language, _)| language))
        .collect()
}

/// Index in the manifest list of the manifest that owns `source`: the nearest of the same
/// language; without one, the nearest of any language (for example the JS files of a Python web app).
/// For test data, only a manifest inside the test data folder counts.
fn nearest_manifest(
    by_location: &BTreeMap<(&str, Language), (usize, &Manifest)>,
    source: &SourceFile,
) -> Option<usize> {
    let in_test_data = has_folder(parent_dir(&source.path), &TEST_DATA_FOLDERS);
    let dirs = || {
        ancestor_dirs(&source.path)
            .take_while(|dir| !in_test_data || has_folder(dir, &TEST_DATA_FOLDERS))
    };
    dirs()
        .find_map(|dir| by_location.get(&(dir, source.language)))
        .or_else(|| {
            dirs().find_map(|dir| {
                by_location
                    .range((dir, Language::Python)..=(dir, Language::Other))
                    .next()
                    .map(|(_, found)| found)
            })
        })
        .map(|(index, _)| *index)
}
