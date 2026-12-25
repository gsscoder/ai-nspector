//! The files of the open repo that direct AI coding agents: instructions, knowledge, agents and
//! skills, tool configuration. Deterministic, no AI. The repo may be untrusted: no link and no
//! reference leads out of it.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::Path;

use ignore::WalkBuilder;
use serde::Serialize;

use crate::error::AppError;
use crate::files::{read_repo_file, repo_file_path};
use crate::git::git;
use crate::scan::{FIXTURE_FOLDERS, Repo, has_folder, is_skipped_dir, parent_dir, relative_path};

/// The declaration order is the display order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Group {
    Instructions,
    Knowledge,
    Agents,
    Config,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFile {
    /// Relative to the repo root, forward slashes.
    pub path: String,
    /// The folder or file of the rule that matched.
    pub source: String,
    pub group: Group,
    pub size: u64,
    /// An agent loads it at session start.
    pub at_start: bool,
    /// Git ignores it.
    pub local: bool,
    /// The repo path of the file that a link leads to; absent for a plain file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_target: Option<String>,
}

/// Paths relative to the repo root. An instruction file loads at session start.
const FILES: &[(&str, Group)] = &[
    ("AGENTS.md", Group::Instructions),
    ("AGENTS.override.md", Group::Instructions),
    ("CLAUDE.md", Group::Instructions),
    ("CLAUDE.local.md", Group::Instructions),
    (".claude/CLAUDE.md", Group::Instructions),
    ("GEMINI.md", Group::Instructions),
    (".cursorrules", Group::Instructions),
    (".windsurfrules", Group::Instructions),
    (".clinerules", Group::Instructions),
    (".github/copilot-instructions.md", Group::Instructions),
    (".junie/AGENTS.md", Group::Instructions),
    (".junie/guidelines.md", Group::Instructions),
    (".mcp.json", Group::Config),
    (".claude/settings.json", Group::Config),
    (".claude/settings.local.json", Group::Config),
    (".cursor/mcp.json", Group::Config),
    (".vscode/mcp.json", Group::Config),
    (".codex/config.toml", Group::Config),
    (".gemini/settings.json", Group::Config),
    ("opencode.json", Group::Config),
    ("opencode.jsonc", Group::Config),
    (".opencode/opencode.json", Group::Config),
    (".opencode/opencode.jsonc", Group::Config),
];
const CLAUDE_RULES: &str = ".claude/rules";
/// Every file below one of these counts; of these, only a rule of Claude Code can load at session
/// start (`is_start_rule`). `.clinerules` can also be a file.
const FOLDERS: &[(&str, Group)] = &[
    (CLAUDE_RULES, Group::Instructions),
    (".cursor/rules", Group::Instructions),
    (".windsurf/rules", Group::Instructions),
    (".devin/rules", Group::Instructions),
    (".clinerules", Group::Instructions),
    (".cline/rules", Group::Instructions),
    (".github/instructions", Group::Instructions),
    ("memory-bank", Group::Knowledge),
    (".agent-files", Group::Knowledge),
    (".claude/agents", Group::Agents),
    (".claude/skills", Group::Agents),
    (".claude/commands", Group::Agents),
    (".agents/skills", Group::Agents),
    (".cursor/agents", Group::Agents),
    (".cursor/commands", Group::Agents),
    (".cursor/skills", Group::Agents),
    (".gemini/commands", Group::Agents),
    (".github/agents", Group::Agents),
    (".github/prompts", Group::Agents),
    (".github/skills", Group::Agents),
    (".opencode/agents", Group::Agents),
    (".opencode/commands", Group::Agents),
];
/// Instructions for one folder: an agent loads them when it works there.
const NESTED_NAMES: [&str; 3] = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"];
/// Files whose `@path` imports load at session start; an import starts at the folder of its file.
const IMPORTING_FILES: [&str; 4] = [
    "CLAUDE.md",
    "CLAUDE.local.md",
    ".claude/CLAUDE.md",
    "GEMINI.md",
];
/// Keeps a git call below the Windows command-line limit of 32767 characters.
const SOURCES_PER_GIT_CALL: usize = 100;

/// Sorted by group, then the files that load at session start, then path. A file that several
/// rules match is listed once, by the first of them.
pub fn find(root: &Path, repo: &Repo) -> Vec<AgentFile> {
    let mut found = Found::default();
    let real_root = root.canonicalize().ok();
    for (rule, group) in FILES {
        if let Some(file) = found.add_file(root, real_root.as_deref(), rule, *group) {
            file.at_start = *group == Group::Instructions;
        }
    }
    for doc in &repo.docs {
        let path = Path::new(&doc.path);
        // An instruction file inside a skill is a part of the skill.
        let is_agent_part = FOLDERS.iter().any(|(folder, group)| {
            *group == Group::Agents && is_same_or_below(path, Path::new(folder))
        });
        if is_nested_instructions(path)
            && !is_agent_part
            && !has_folder(parent_dir(&doc.path), &FIXTURE_FOLDERS)
        {
            found.add(&doc.path, &doc.path, Group::Instructions, doc.size);
        }
    }
    for (rule, group) in FOLDERS {
        if !root.join(rule).is_dir() {
            continue;
        }
        let folder = path_on_disk(root, rule);
        for (path, size) in folder_files(root, &folder) {
            let file = found.add(&path, &folder, *group, size);
            file.at_start = *rule == CLAUDE_RULES && is_start_rule(root, &path);
        }
    }
    let targets = referenced_paths(root, &found, repo);
    for doc in &repo.docs {
        // The topmost folder, so the docs of one tree share their source.
        let source = Path::new(&doc.path)
            .ancestors()
            .filter_map(Path::to_str)
            .filter(|path| targets.contains(*path))
            .last();
        if let Some(source) = source {
            found.add(&doc.path, source, Group::Knowledge, doc.size);
        }
    }
    // Last: an imported file that a rule lists keeps the group of that rule.
    for path in import_targets(root) {
        if let Some(file) = found.add_file(root, real_root.as_deref(), &path, Group::Knowledge) {
            file.at_start = true;
        }
    }
    let mut files: Vec<AgentFile> = found.0.into_values().collect();
    mark_local(root, &mut files);
    // Stable: the map gave the files in path order.
    files.sort_by_key(|file| (file.group, !file.at_start));
    files
}

/// The text of a repo file without its byte order mark, which would hide what the first line says.
fn read_text(root: &Path, path: &str) -> Result<String, AppError> {
    let mut text = read_repo_file(root, path)?;
    if text.starts_with('\u{feff}') {
        text.remove(0);
    }
    Ok(text)
}

/// Whether Claude Code loads this file of its rules folder at session start: a Markdown file whose
/// frontmatter has no `paths`.
fn is_start_rule(root: &Path, path: &str) -> bool {
    path.ends_with(".md") && read_text(root, path).is_ok_and(|text| !has_paths_key(&text))
}

fn has_paths_key(text: &str) -> bool {
    let mut lines = text.lines().map(str::trim_end);
    lines.next() == Some("---")
        && lines
            .take_while(|line| *line != "---")
            .any(|line| line.starts_with("paths:"))
}

/// The repo paths that the watch must report although its filter can drop them: the targets of the
/// links of `FILES` and the imported files, also missing ones.
pub(crate) fn watch_targets(root: &Path) -> Vec<String> {
    let real_root = root.canonicalize().ok();
    let imports = import_targets(root);
    let mut targets: Vec<String> = FILES
        .iter()
        .map(|(rule, _)| *rule)
        .chain(imports.iter().map(String::as_str))
        .filter_map(|path| match repo_file_path(root, path) {
            Ok(full) => relative_path(real_root.as_deref()?, &full),
            Err(_) => missing_link_target(root, path),
        })
        .collect();
    targets.extend(imports);
    targets
}

/// The target of the link `rule` when no file is there yet; `None` when it is or can be out of the
/// repo.
// ponytail: an absolute target is not followed, even into the repo.
fn missing_link_target(root: &Path, rule: &str) -> Option<String> {
    let link = root.join(rule);
    let target = fs::read_link(&link).ok()?;
    if link.exists() || target.is_absolute() {
        return None;
    }
    let target = resolve(parent_dir(rule), target.to_str()?)?;
    let is_behind_link = folders_of(&target)
        .filter(|folder| !folder.as_os_str().is_empty())
        .any(|folder| root.join(folder).is_symlink());
    (!is_behind_link).then_some(target)
}

/// Whether `relative` matches a rule, lies in the folder of a rule or is a parent folder of a rule
/// (`.claude`). Does not touch the disk.
pub(crate) fn is_agent_path(relative: &Path) -> bool {
    !relative.components().any(|part| part.as_os_str() == ".git")
        && (FILES
            .iter()
            .chain(FOLDERS)
            .any(|(rule, _)| is_same_or_below(Path::new(rule), relative))
            || FOLDERS
                .iter()
                .any(|(folder, _)| is_same_or_below(relative, Path::new(folder))))
}

/// Ignores case on Windows, as the file system does.
fn is_same_or_below(path: &Path, folder: &Path) -> bool {
    if !cfg!(windows) {
        return path.starts_with(folder);
    }
    let mut parts = path.components();
    folder.components().all(|expected| {
        parts
            .next()
            .is_some_and(|part| part.as_os_str().eq_ignore_ascii_case(expected.as_os_str()))
    })
}

/// An instruction file below the repo root.
pub(crate) fn is_nested_instructions(relative: &Path) -> bool {
    relative.components().count() > 1
        && relative.file_name().is_some_and(|file_name| {
            NESTED_NAMES
                .iter()
                .any(|name| is_same_or_below(Path::new(file_name), Path::new(name)))
        })
}

/// The files by path; the first rule that adds a path wins.
#[derive(Default)]
struct Found(BTreeMap<String, AgentFile>);

impl Found {
    /// Adds the file at `path`, also through a link; `None` without a file there and for a link out
    /// of the repo.
    fn add_file(
        &mut self,
        root: &Path,
        real_root: Option<&Path>,
        path: &str,
        group: Group,
    ) -> Option<&mut AgentFile> {
        let full = repo_file_path(root, path).ok()?;
        let size = fs::metadata(&full).ok()?.len();
        let path = path_on_disk(root, path);
        let link_target = real_root
            .and_then(|real_root| relative_path(real_root, &full))
            .filter(|target| *target != path);
        let file = self.add(&path, &path, group, size);
        file.link_target = link_target;
        Some(file)
    }

    fn add(&mut self, path: &str, source: &str, group: Group, size: u64) -> &mut AgentFile {
        self.0.entry(path.to_owned()).or_insert_with(|| AgentFile {
            path: path.to_owned(),
            source: source.to_owned(),
            group,
            size,
            at_start: false,
            local: false,
            link_target: None,
        })
    }
}

/// The existing `path` with its names as the disk has them: Windows finds a file in any case.
/// Does not resolve a link.
fn path_on_disk(root: &Path, path: &str) -> String {
    let mut found = String::new();
    for part in path.split('/') {
        let name = fs::read_dir(root.join(&found))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.eq_ignore_ascii_case(part))
            .max_by_key(|name| name == part); // the exact name wins
        if !found.is_empty() {
            found.push('/');
        }
        found.push_str(name.as_deref().unwrap_or(part));
    }
    found
}

/// Path and size of every file below the existing `folder`, also of files that git ignores.
fn folder_files(root: &Path, folder: &str) -> Vec<(String, u64)> {
    let start = root.join(folder);
    // The walk follows no link below its start, but it would follow the start itself.
    let is_linked = start
        .ancestors()
        .take_while(|path| *path != root)
        .any(Path::is_symlink);
    if is_linked {
        return Vec::new();
    }
    WalkBuilder::new(start)
        .standard_filters(false)
        .filter_entry(|entry| entry.file_name() != ".git" && !is_skipped_dir(entry))
        .build()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_some_and(|t| t.is_file()))
        .filter_map(|entry| {
            Some((
                relative_path(root, entry.path())?,
                entry.metadata().ok()?.len(),
            ))
        })
        .collect()
}

/// The docs, and the folders of docs without project source, that the instruction files name.
// ponytail: one hop; a doc that only another doc names is not found.
fn referenced_paths(root: &Path, found: &Found, repo: &Repo) -> HashSet<String> {
    let docs: HashSet<&str> = repo.docs.iter().map(|doc| doc.path.as_str()).collect();
    let sources = repo.projects.iter().flat_map(|project| &project.files);
    let source_folders: HashSet<&Path> = sources.flat_map(|file| folders_of(file)).collect();
    let doc_folders: HashSet<&Path> = docs
        .iter()
        .flat_map(|doc| folders_of(doc))
        .filter(|folder| !source_folders.contains(folder))
        .collect();

    let mut targets = HashSet::new();
    let instructions = found
        .0
        .values()
        .filter(|file| file.group == Group::Instructions);
    for file in instructions {
        // A file that is too large or not text names nothing.
        let Ok(text) = read_text(root, &file.path) else {
            continue;
        };
        for word in path_words(&text) {
            let word = word.trim_start_matches('@');
            // A bare word such as `docs` is prose, not a folder.
            let can_be_folder = word.contains(SEPARATORS);
            let target = [parent_dir(&file.path), ""]
                .into_iter()
                .filter_map(|base| resolve(base, word))
                .find(|path| {
                    docs.contains(path.as_str())
                        || (can_be_folder && doc_folders.contains(Path::new(path)))
                });
            targets.extend(target);
        }
    }
    targets
}

fn folders_of(path: &str) -> impl Iterator<Item = &Path> {
    Path::new(path).ancestors().skip(1)
}

/// The repo paths that the `@path` imports name, in the files that support them; a file need not be
/// there.
// ponytail: one hop; the imports of an imported file are not followed.
fn import_targets(root: &Path) -> Vec<String> {
    let mut targets = Vec::new();
    for file in IMPORTING_FILES {
        let Ok(text) = read_text(root, file) else {
            continue;
        };
        let paths = text_outside_code(&text)
            .into_iter()
            .flat_map(str::split_whitespace)
            .filter_map(|word| path_words(word.strip_prefix('@')?).next())
            .filter_map(|path| resolve(parent_dir(file), path))
            .filter(|path| {
                !path
                    .split('/')
                    .any(|part| part.eq_ignore_ascii_case(".git"))
            });
        targets.extend(paths);
    }
    targets
}

/// The parts of a Markdown text outside fenced blocks and backticks.
fn text_outside_code(text: &str) -> Vec<&str> {
    let mut is_fenced = false;
    let mut parts = Vec::new();
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            is_fenced = !is_fenced;
        } else if !is_fenced {
            parts.extend(line.split('`').step_by(2));
        }
    }
    parts
}

const SEPARATORS: [char; 2] = ['/', '\\'];

/// The words of `text` that can be a path, without the Markdown and punctuation around them.
fn path_words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| c.is_whitespace() || "`'\"()[]{}<>,;:|*#".contains(c))
        .map(|word| word.trim_end_matches(['.', '!', '?']))
        .filter(|word| !word.is_empty())
}

/// `path` seen from the folder `base`, as a path from the repo root; `None` for an absolute path,
/// the root itself and a path out of the repo. Does not touch the disk.
fn resolve(base: &str, path: &str) -> Option<String> {
    if path.starts_with(SEPARATORS) {
        return None;
    }
    let mut parts = Vec::new();
    for part in base.split('/').chain(path.split(SEPARATORS)) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Without git, or when a git call fails, no file is marked.
fn mark_local(root: &Path, files: &mut [AgentFile]) {
    let sources: BTreeSet<&str> = files.iter().map(|file| file.source.as_str()).collect();
    let ignored: Vec<String> = Vec::from_iter(sources)
        .chunks(SOURCES_PER_GIT_CALL)
        .filter_map(|chunk| {
            let mut args = vec![
                "--literal-pathspecs",
                "ls-files",
                "-z",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--",
            ];
            args.extend(chunk);
            git(root, &args)
        })
        .collect();
    let ignored: HashSet<&Path> = ignored
        .iter()
        .flat_map(|listed| listed.split('\0'))
        .filter(|path| !path.is_empty())
        .map(Path::new)
        .collect();
    for file in files {
        // Git lists a repo inside the repo as its folder only.
        file.local = Path::new(&file.path)
            .ancestors()
            .any(|path| ignored.contains(path));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::link_file;
    use crate::git::{commit_all, committed_repo};
    use crate::scan::scan_repo;
    use tempfile::{TempDir, tempdir};

    fn write(root: &Path, files: &[(&str, &str)]) {
        for (path, text) in files {
            let full = root.join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, text).unwrap();
        }
    }

    fn repo_with(files: &[(&str, &str)]) -> TempDir {
        let dir = tempdir().unwrap();
        write(dir.path(), files);
        dir
    }

    fn found(root: &Path) -> Vec<AgentFile> {
        find(root, &scan_repo(root).unwrap())
    }

    fn paths(files: &[AgentFile]) -> Vec<&str> {
        files.iter().map(|file| file.path.as_str()).collect()
    }

    fn file<'a>(files: &'a [AgentFile], path: &str) -> &'a AgentFile {
        files.iter().find(|file| file.path == path).unwrap()
    }

    #[test]
    fn each_group_is_found_in_display_order() {
        let dir = repo_with(&[
            (".mcp.json", "{}"),
            (".opencode/opencode.jsonc", "{}"),
            (".claude/skills/review/SKILL.md", "x"),
            (".claude/agents/a.md", "x"),
            ("memory-bank/b.md", "x"),
            (".cursor/rules/r.mdc", "x"),
            (".junie/AGENTS.md", "x"),
            ("AGENTS.md", "12345"),
            (".claude/worktrees/w/AGENTS.md", "x"),
            (".claude/history.txt", "x"),
        ]);
        let files = found(dir.path());
        let listed: Vec<_> = files
            .iter()
            .map(|f| (f.path.as_str(), f.source.as_str(), f.group, f.at_start))
            .collect();
        assert_eq!(
            listed,
            [
                (
                    ".junie/AGENTS.md",
                    ".junie/AGENTS.md",
                    Group::Instructions,
                    true
                ),
                ("AGENTS.md", "AGENTS.md", Group::Instructions, true),
                (
                    ".cursor/rules/r.mdc",
                    ".cursor/rules",
                    Group::Instructions,
                    false
                ),
                ("memory-bank/b.md", "memory-bank", Group::Knowledge, false),
                (
                    ".claude/agents/a.md",
                    ".claude/agents",
                    Group::Agents,
                    false
                ),
                (
                    ".claude/skills/review/SKILL.md",
                    ".claude/skills",
                    Group::Agents,
                    false
                ),
                (".mcp.json", ".mcp.json", Group::Config, false),
                (
                    ".opencode/opencode.jsonc",
                    ".opencode/opencode.jsonc",
                    Group::Config,
                    false
                ),
            ]
        );
        assert_eq!(file(&files, "AGENTS.md").size, 5);
    }

    #[test]
    fn serializes_as_the_frontend_type() {
        let file = AgentFile {
            path: "a".into(),
            source: "b".into(),
            group: Group::Instructions,
            size: 1,
            at_start: true,
            local: false,
            link_target: None,
        };
        assert_eq!(
            serde_json::to_string(&file).unwrap(),
            r#"{"path":"a","source":"b","group":"instructions","size":1,"atStart":true,"local":false}"#
        );
        let link = AgentFile {
            link_target: Some("c".into()),
            ..file
        };
        assert!(
            serde_json::to_string(&link)
                .unwrap()
                .ends_with(r#""linkTarget":"c"}"#)
        );
    }

    #[test]
    fn clinerules_is_a_file_at_start_or_a_conditional_folder() {
        let as_file = repo_with(&[(".clinerules", "x")]);
        assert!(file(&found(as_file.path()), ".clinerules").at_start);
        let as_folder = repo_with(&[(".clinerules/a.md", "x")]);
        assert!(!file(&found(as_folder.path()), ".clinerules/a.md").at_start);
    }

    #[test]
    fn a_claude_rule_loads_at_start_only_without_paths() {
        let dir = repo_with(&[
            (".claude/rules/plain.md", "x\npaths: prose"),
            (
                ".claude/rules/deep/other_key.md",
                "---\ntitle: a\n---\npaths: prose",
            ),
            (
                ".claude/rules/list.md",
                "---\npaths:\n  - \"src/**\"\n---\nx",
            ),
            (
                ".claude/rules/text.md",
                "---\r\ntitle: a\r\npaths: src/**\r\n---\r\nx",
            ),
            (".claude/rules/notes.txt", "x"),
            (".cursor/rules/r.mdc", "x"),
        ]);
        let files = found(dir.path());
        assert_eq!(files.len(), 6);
        for (path, at_start) in [
            (".claude/rules/plain.md", true),
            (".claude/rules/deep/other_key.md", true),
            (".claude/rules/list.md", false),
            (".claude/rules/text.md", false),
            (".claude/rules/notes.txt", false),
            (".cursor/rules/r.mdc", false),
        ] {
            assert_eq!(file(&files, path).at_start, at_start, "{path}");
        }
    }

    #[test]
    fn an_ignored_file_is_local_and_a_tracked_file_is_not() {
        let dir = tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        write(
            d,
            &[
                (".gitignore", ".claude/\n"),
                ("AGENTS.md", "x"),
                (".claude/agents/[a] é.md", "x"),
                // A cloned skill: git lists only its folder.
                (".claude/skills/cloned/SKILL.md", "x"),
            ],
        );
        commit_all(d, "y");
        assert!(committed_repo(&d.join(".claude/skills/cloned")));
        let files = found(d);
        assert!(!file(&files, "AGENTS.md").local);
        assert!(file(&files, ".claude/agents/[a] é.md").local);
        assert!(file(&files, ".claude/skills/cloned/SKILL.md").local);
    }

    #[test]
    fn without_git_no_file_is_local() {
        let dir = repo_with(&[(".gitignore", ".claude/\n"), (".claude/agents/a.md", "x")]);
        assert!(!file(&found(dir.path()), ".claude/agents/a.md").local);
    }

    #[test]
    fn git_data_and_installed_packages_in_an_agent_folder_are_skipped() {
        let dir = repo_with(&[
            (".claude/skills/s/SKILL.md", "x"),
            (".claude/skills/s/.git/HEAD", "x"),
            (".claude/skills/s/node_modules/p/README.md", "x"),
        ]);
        assert_eq!(paths(&found(dir.path())), [".claude/skills/s/SKILL.md"]);
    }

    #[test]
    fn nested_instruction_files_are_conditional_and_fixtures_are_skipped() {
        let dir = repo_with(&[
            ("pkg/AGENTS.md", "x"),
            ("tests/fixtures/app/CLAUDE.md", "x"),
        ]);
        let files = found(dir.path());
        assert_eq!(paths(&files), ["pkg/AGENTS.md"]);
        assert_eq!(files[0].group, Group::Instructions);
        assert!(!files[0].at_start);
    }

    #[test]
    fn a_nested_instruction_file_matches_in_any_case_on_windows_only() {
        let dir = repo_with(&[("pkg/Claude.md", "x"), ("pkg/agents.md", "x")]);
        let expected: &[&str] = if cfg!(windows) {
            &["pkg/Claude.md", "pkg/agents.md"]
        } else {
            &[]
        };
        assert_eq!(paths(&found(dir.path())), expected);
    }

    #[test]
    fn a_byte_order_mark_hides_no_frontmatter_import_or_reference() {
        let dir = repo_with(&[
            (".claude/rules/r.md", "\u{feff}---\npaths: src/**\n---\nx"),
            ("CLAUDE.md", "\u{feff}@docs/a.md"),
            ("AGENTS.md", "\u{feff}docs/b.md"),
            ("docs/a.md", "x"),
            ("docs/b.md", "x"),
        ]);
        let files = found(dir.path());
        assert!(!file(&files, ".claude/rules/r.md").at_start);
        assert!(file(&files, "docs/a.md").at_start);
        assert_eq!(file(&files, "docs/b.md").group, Group::Knowledge);
    }

    #[test]
    fn an_instruction_file_inside_a_skill_belongs_to_the_skill() {
        let dir = repo_with(&[(".github/skills/x/AGENTS.md", "x")]);
        let files = found(dir.path());
        assert_eq!(paths(&files), [".github/skills/x/AGENTS.md"]);
        assert_eq!(files[0].group, Group::Agents);
    }

    #[test]
    fn a_reference_adds_a_doc_and_the_docs_of_a_folder() {
        let dir = repo_with(&[
            (
                "AGENTS.md",
                "See [spec](./spec.md#goal), **docs/guides/** and `other.md`.\nplans are docs",
            ),
            ("pkg/CLAUDE.md", "read local.md, then ..\\up.md."),
            ("spec.md", "third.md"),
            ("other.md", "x"),
            ("third.md", "one hop only"),
            ("up.md", "x"),
            ("local.md", "the file next to CLAUDE.md wins"),
            ("pkg/local.md", "x"),
            ("docs/top.md", "x"),
            ("docs/guides/a.md", "x"),
            ("docs/guides/deep/b.md", "x"),
        ]);
        let files = found(dir.path());
        let knowledge: Vec<_> = files
            .iter()
            .filter(|f| f.group == Group::Knowledge)
            .map(|f| (f.path.as_str(), f.source.as_str()))
            .collect();
        assert_eq!(
            knowledge,
            [
                ("docs/guides/a.md", "docs/guides"),
                ("docs/guides/deep/b.md", "docs/guides"),
                ("other.md", "other.md"),
                ("pkg/local.md", "pkg/local.md"),
                ("spec.md", "spec.md"),
                ("up.md", "up.md"),
            ]
        );
    }

    #[test]
    fn a_folder_with_source_and_the_repo_root_are_no_knowledge() {
        let dir = repo_with(&[
            (
                "AGENTS.md",
                "`src/`, `./`, `src/..`, `../`, https://x.io/docs/, /docs/",
            ),
            ("src/notes.md", "x"),
            ("src/deep/a.ts", "x"),
            ("docs/a.md", "x"),
        ]);
        assert_eq!(paths(&found(dir.path())), ["AGENTS.md"]);
    }

    #[test]
    fn an_import_outside_code_loads_at_start() {
        let dir = repo_with(&[
            (
                "CLAUDE.md",
                "@docs/a.md, and `@docs/b.md`\n```\n@docs/c.md\n```\n@.claude/rules/r.md @../out.md",
            ),
            ("AGENTS.md", "@docs/d.md"),
            ("docs/a.md", "x"),
            ("docs/b.md", "x"),
            ("docs/c.md", "x"),
            ("docs/d.md", "x"),
            (".claude/rules/r.md", "---\npaths: src/**\n---"),
        ]);
        let files = found(dir.path());
        assert_eq!(files.len(), 7);
        for (path, at_start) in [
            ("docs/a.md", true),
            ("docs/b.md", false),
            ("docs/c.md", false),
            ("docs/d.md", false),
            (".claude/rules/r.md", true),
        ] {
            assert_eq!(file(&files, path).at_start, at_start, "{path}");
        }
    }

    #[test]
    fn an_import_of_a_claude_file_resolves_from_the_folder_of_that_file() {
        let dir = repo_with(&[
            ("CLAUDE.local.md", "@docs/a.md"),
            (".claude/CLAUDE.md", "@rules/r.md @../docs/b.md @docs/c.md"),
            ("AGENTS.md", "docs/"),
            ("docs/a.md", "x"),
            ("docs/b.md", "x"),
            ("docs/c.md", "x"),
            (".claude/rules/r.md", "---\npaths: src/**\n---"),
        ]);
        let files = found(dir.path());
        for (path, at_start) in [
            ("docs/a.md", true),
            ("docs/b.md", true),
            ("docs/c.md", false),
            (".claude/rules/r.md", true),
        ] {
            assert_eq!(file(&files, path).at_start, at_start, "{path}");
        }
    }

    #[test]
    fn an_import_adds_an_unlisted_file_of_the_repo() {
        let dir = repo_with(&[
            (
                "CLAUDE.md",
                "@package.json @.git/config @gone.md @../out.md @docs",
            ),
            ("package.json", "{}"),
            (".git/config", "x"),
            ("docs/a.txt", "x"),
        ]);
        let files = found(dir.path());
        assert_eq!(paths(&files), ["CLAUDE.md", "package.json"]);
        let imported = file(&files, "package.json");
        assert_eq!(imported.group, Group::Knowledge);
        assert_eq!(imported.source, "package.json");
        assert!(imported.at_start);
    }

    #[test]
    fn a_link_inside_the_repo_is_its_own_entry_and_a_link_out_is_refused() {
        let dir = repo_with(&[("AGENTS.md", "12345")]);
        let outside = repo_with(&[("secret.md", "x")]);
        if !link_file(Path::new("AGENTS.md"), &dir.path().join("CLAUDE.md"))
            || !link_file(
                &outside.path().join("secret.md"),
                &dir.path().join("GEMINI.md"),
            )
        {
            return;
        }
        let files = found(dir.path());
        assert_eq!(paths(&files), ["AGENTS.md", "CLAUDE.md"]);
        assert_eq!(file(&files, "CLAUDE.md").size, 5);
        assert_eq!(
            file(&files, "CLAUDE.md").link_target.as_deref(),
            Some("AGENTS.md")
        );
        assert_eq!(file(&files, "AGENTS.md").link_target, None);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_differs_from_its_rule_in_case_has_its_name_on_disk() {
        let dir = tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        write(
            d,
            &[
                (".gitignore", "Agents.md\n"),
                ("Agents.md", "x"),
                ("CLAUDE.md", "@Agents.md"),
                (".Junie/Guidelines.md", "x"),
            ],
        );
        let files = found(d);
        assert_eq!(
            paths(&files),
            [".Junie/Guidelines.md", "Agents.md", "CLAUDE.md"]
        );
        assert!(files.iter().all(|file| file.link_target.is_none()));
        assert!(file(&files, "Agents.md").local);
        assert!(is_agent_path(Path::new("Agents.md")));
        assert!(is_agent_path(Path::new(".Junie/Guidelines.md")));
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_that_differs_from_its_rule_in_case_has_its_name_on_disk() {
        let dir = repo_with(&[
            ("AGENTS.md", "Memory-Bank/a.md"),
            ("CLAUDE.md", "@memory-bank/a.md"),
            ("Memory-Bank/a.md", "x"),
            (".Claude/Rules/deep/r.md", "x"),
        ]);
        let files = found(dir.path());
        let listed: Vec<_> = files
            .iter()
            .map(|f| (f.path.as_str(), f.source.as_str(), f.at_start))
            .collect();
        assert_eq!(
            listed,
            [
                (".Claude/Rules/deep/r.md", ".Claude/Rules", true),
                ("AGENTS.md", "AGENTS.md", true),
                ("CLAUDE.md", "CLAUDE.md", true),
                ("Memory-Bank/a.md", "Memory-Bank", true),
            ]
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_skill_folder_that_differs_from_its_rule_in_case_keeps_its_instruction_files() {
        let dir = repo_with(&[(".github/Skills/x/AGENTS.md", "x")]);
        let files = found(dir.path());
        assert_eq!(paths(&files), [".github/Skills/x/AGENTS.md"]);
        assert_eq!(files[0].group, Group::Agents);
    }

    #[cfg(windows)]
    #[test]
    fn a_link_that_differs_from_its_rule_in_case_keeps_its_own_path() {
        let dir = repo_with(&[("AGENTS.md", "x")]);
        if !link_file(Path::new("AGENTS.md"), &dir.path().join("Claude.md")) {
            return;
        }
        let files = found(dir.path());
        assert_eq!(paths(&files), ["AGENTS.md", "Claude.md"]);
        assert_eq!(files[1].link_target.as_deref(), Some("AGENTS.md"));
    }

    /// `false` when the OS refuses to create the link (Windows without the privilege): the test skips.
    fn link_dir(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        let created = std::os::unix::fs::symlink(target, link);
        #[cfg(windows)]
        let created = std::os::windows::fs::symlink_dir(target, link);
        created.is_ok()
    }

    #[test]
    fn a_linked_folder_is_not_entered() {
        let outside = repo_with(&[("agents/a.md", "x")]);
        let parent = tempdir().unwrap();
        let folder = repo_with(&[(".claude/settings.json", "{}")]);
        if !link_dir(outside.path(), &parent.path().join(".claude"))
            || !link_dir(
                &outside.path().join("agents"),
                &folder.path().join(".claude/agents"),
            )
        {
            return;
        }
        assert!(found(parent.path()).is_empty());
        assert_eq!(paths(&found(folder.path())), [".claude/settings.json"]);
    }

    #[test]
    fn a_file_that_matches_two_rules_appears_once_in_the_first_group() {
        let dir = repo_with(&[
            ("AGENTS.md", "CLAUDE.md, memory-bank/ and memory-bank/a.md"),
            ("CLAUDE.md", "@AGENTS.md"),
            ("memory-bank/a.md", "x"),
            ("memory-bank/AGENTS.md", "x"),
        ]);
        let files = found(dir.path());
        assert_eq!(
            paths(&files),
            [
                "AGENTS.md",
                "CLAUDE.md",
                "memory-bank/AGENTS.md",
                "memory-bank/a.md"
            ]
        );
        assert_eq!(files[2].group, Group::Instructions);
    }

    #[test]
    fn more_files_than_one_git_call_takes_are_all_marked() {
        let dir = tempdir().unwrap();
        let d = dir.path();
        if !committed_repo(d) {
            return;
        }
        for n in 0..SOURCES_PER_GIT_CALL + 5 {
            write(d, &[(&format!("p{n}/AGENTS.md"), "x")]);
        }
        // The scan does not read this file, git does.
        write(d, &[(".git/info/exclude", "AGENTS.md\n")]);
        let mut repo = scan_repo(d).unwrap();
        repo.docs = (0..SOURCES_PER_GIT_CALL + 5)
            .map(|n| crate::scan::DocFile {
                path: format!("p{n}/AGENTS.md"),
                size: 1,
                suggested: false,
            })
            .collect();
        let files = find(d, &repo);
        assert_eq!(files.len(), SOURCES_PER_GIT_CALL + 5);
        assert!(files.iter().all(|file| file.local));
    }

    #[test]
    fn agent_paths_are_the_rules_their_content_and_their_parents() {
        for path in [
            ".claude",
            ".claude/agents",
            ".claude/agents/x.md",
            ".claude/settings.local.json",
            ".vscode",
            ".mcp.json",
            "AGENTS.md",
            "memory-bank/deep/a.md",
        ] {
            assert!(is_agent_path(Path::new(path)), "{path}");
        }
        for path in [
            ".claude/worktrees",
            ".claude/worktrees/x",
            ".claude/worktrees/x/.claude/agents/a.md",
            ".claude/skills/s/.git/index",
            ".vscode/settings.json",
            "node_modules/p/AGENTS.md",
            "src/a.rs",
        ] {
            assert!(!is_agent_path(Path::new(path)), "{path}");
        }
    }
}
