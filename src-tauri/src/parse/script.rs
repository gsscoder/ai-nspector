//! TypeScript and JavaScript: module specifiers, path aliases, top-level declarations.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Deserialize;
use tree_sitter::Node;

use super::origin::{self, Dependency, Origin};
use super::paths::{join, normalize, parent_dir};
use super::{Dialect, Symbol, SymbolKind, each_node, named_symbol, node_text, read_utf8};

const SOURCE_EXTENSIONS: [&str; 8] = ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"];

/// Per folder, the first one that can be read wins.
const CONFIG_NAMES: [&str; 2] = ["tsconfig.json", "jsconfig.json"];

/// `json5` recurses without a depth limit, so a config with more opening brackets is not parsed;
/// far above what a real config holds.
const MAX_CONFIG_BRACKETS: usize = 500;

/// Module specifiers found in `import`/`export ... from`/`require()`/`import()`,
/// in document order, together with the top-level symbols.
pub(super) fn extract(root: Node, source: &str) -> (Vec<String>, Vec<Symbol>) {
    (specifiers(root, source), symbols(root, source))
}

fn specifiers(root: Node, source: &str) -> Vec<String> {
    let mut found = Vec::new();
    each_node(root, |node| {
        let literal = match node.kind() {
            "import_statement" | "export_statement" | "import_require_clause" => {
                node.child_by_field_name("source")
            }
            "call_expression" => loaded_module(node, source),
            _ => None,
        };
        found.extend(
            literal
                .and_then(|node| string_value(node, source))
                .map(str::to_string),
        );
    });
    found
}

/// First argument of `require(...)` or `import(...)`.
fn loaded_module<'tree>(call: Node<'tree>, source: &str) -> Option<Node<'tree>> {
    let function = call.child_by_field_name("function")?;
    let loads_module = function.kind() == "import"
        || (function.kind() == "identifier" && node_text(function, source) == "require");
    if !loads_module {
        return None;
    }
    let arguments = call.child_by_field_name("arguments")?;
    arguments.named_child(0)
}

/// Text of a plain string literal without its quotes; `None` for any other node.
fn string_value<'a>(node: Node, source: &'a str) -> Option<&'a str> {
    if node.kind() != "string" {
        return None;
    }
    node_text(node, source)
        .strip_prefix(['"', '\''])?
        .strip_suffix(['"', '\''])
}

fn symbols(root: Node, source: &str) -> Vec<Symbol> {
    let mut cursor = root.walk();
    root.named_children(&mut cursor)
        .filter_map(|node| symbol(node, source))
        .collect()
}

fn symbol(node: Node, source: &str) -> Option<Symbol> {
    if node.kind() != "export_statement" {
        return declaration(node, source);
    }
    if let Some(declared) = node.child_by_field_name("declaration") {
        return declaration(declared, source);
    }
    declaration(node.child_by_field_name("value")?, source)
}

fn declaration(node: Node, source: &str) -> Option<Symbol> {
    let kind = match node.kind() {
        "class_declaration" | "abstract_class_declaration" | "class" => SymbolKind::Class,
        "function_declaration"
        | "generator_function_declaration"
        | "function_expression"
        | "generator_function" => SymbolKind::Function,
        "interface_declaration" => SymbolKind::Interface,
        "enum_declaration" => SymbolKind::Enum,
        "type_alias_declaration" => SymbolKind::Type,
        _ => return None,
    };
    named_symbol(node, source, kind)
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ConfigFile {
    compiler_options: CompilerOptions,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct CompilerOptions {
    base_url: Option<String>,
    paths: BTreeMap<String, Vec<String>>,
}

/// The module resolution settings of one config file, with repo-relative folders.
struct Aliases {
    base_url: Option<String>,
    /// Folder that the targets of `paths` start from: `baseUrl`, else the folder of the config.
    paths_dir: String,
    paths: BTreeMap<String, Vec<String>>,
}

/// A `paths` entry that matches a specifier.
struct Alias<'a> {
    /// Text before the `*`, or the whole key without one.
    prefix: &'a str,
    /// Text of the specifier that the `*` stands for.
    captured: &'a str,
    targets: &'a [String],
}

impl Aliases {
    /// `None` for a config that cannot be read or parsed: it gives no aliases.
    fn read(repo_root: &Path, dir: &str, name: &str) -> Option<Self> {
        let text = read_utf8(&repo_root.join(dir).join(name))?;
        let brackets = text.bytes().filter(|byte| matches!(byte, b'{' | b'['));
        if brackets.count() > MAX_CONFIG_BRACKETS {
            return None;
        }
        let config: ConfigFile = json5::from_str(text.trim_start_matches('\u{feff}')).ok()?;
        let options = config.compiler_options;
        let base_url = options
            .base_url
            .and_then(|base| normalize(&join(dir, &base)));
        Some(Self {
            paths_dir: base_url.clone().unwrap_or_else(|| dir.to_string()),
            base_url,
            paths: options.paths,
        })
    }

    /// The matching entry with the longest prefix; an exact key beats every pattern.
    fn alias<'a>(&'a self, specifier: &'a str) -> Option<Alias<'a>> {
        if let Some((key, targets)) = self.paths.get_key_value(specifier) {
            return Some(Alias {
                prefix: key,
                captured: "",
                targets,
            });
        }
        self.paths
            .iter()
            .filter_map(|(key, targets)| {
                let (prefix, suffix) = key.split_once('*')?;
                let captured = specifier.strip_prefix(prefix)?.strip_suffix(suffix)?;
                Some(Alias {
                    prefix,
                    captured,
                    targets,
                })
            })
            .max_by_key(|alias| alias.prefix.len())
    }

    /// Whether a `paths` entry makes the specifier internal. A catch-all `*` pattern also matches
    /// every package, so it proves nothing; an entry that only redirects into `node_modules` swaps
    /// one package for another.
    fn claims(&self, specifier: &str) -> bool {
        let installed = |target: &String| target.split('/').any(|part| part == "node_modules");
        self.alias(specifier)
            .is_some_and(|alias| !alias.prefix.is_empty() && !alias.targets.iter().all(installed))
    }

    fn find(&self, files: &BTreeSet<String>, specifier: &str) -> Option<String> {
        let found = |path: String| find_module(files, &normalize(&path)?);
        match self.alias(specifier) {
            Some(alias) => alias.targets.iter().find_map(|target| {
                found(join(
                    &self.paths_dir,
                    &target.replacen('*', alias.captured, 1),
                ))
            }),
            None => found(join(self.base_url.as_deref()?, specifier)),
        }
    }
}

/// Path aliases of every `tsconfig.json` or `jsconfig.json` in a folder above or beside a project script.
///
/// The configs are not source files, so they are read from disk here, once per folder.
///
/// ponytail: `extends` and `references` are not followed.
pub(super) struct Configs {
    by_dir: BTreeMap<String, Aliases>,
}

impl Configs {
    pub(super) fn new(repo_root: &Path, files: &BTreeSet<String>) -> Self {
        let mut dirs = BTreeSet::new();
        let scripts = files.iter().filter(|file| {
            matches!(
                Dialect::from_path(file),
                Some(Dialect::TypeScript | Dialect::Tsx | Dialect::JavaScript)
            )
        });
        for file in scripts {
            let mut dir = parent_dir(file);
            while dirs.insert(dir) {
                dir = parent_dir(dir);
            }
        }
        let by_dir = dirs
            .into_iter()
            .filter_map(|dir| {
                let aliases = CONFIG_NAMES
                    .iter()
                    .find_map(|name| Aliases::read(repo_root, dir, name))?;
                Some((dir.to_string(), aliases))
            })
            .collect();
        Self { by_dir }
    }

    /// Aliases of the config that governs `file`: the nearest one above it.
    fn nearest(&self, file: &str) -> Option<&Aliases> {
        std::iter::successors(Some(parent_dir(file)), |dir| {
            (!dir.is_empty()).then(|| parent_dir(dir))
        })
        .find_map(|dir| self.by_dir.get(dir))
    }
}

/// The project files that the specifiers of `file` point to, and one dependency per specifier.
///
/// A relative specifier (`./`, `../`) starts at the folder of `file`; any other goes through the
/// `paths` and `baseUrl` of the governing config, and is a package when no file matches. A path
/// is matched as written, then with a `.js`/`.jsx`/`.mjs`/`.cjs` ending mapped to its
/// TypeScript source (ESM style), then with each source extension appended, then as a
/// folder with an `index.*` file.
pub(super) fn links(
    configs: &Configs,
    files: &BTreeSet<String>,
    file: &str,
    specifiers: &[String],
) -> (Vec<String>, Vec<Dependency>) {
    let aliases = configs.nearest(file);
    let mut targets = Vec::new();
    let mut dependencies = Vec::new();
    for specifier in specifiers.iter().filter(|specifier| !specifier.is_empty()) {
        let target = if is_relative(specifier) {
            normalize(&join(parent_dir(file), specifier)).and_then(|path| find_module(files, &path))
        } else {
            aliases.and_then(|aliases| aliases.find(files, specifier))
        };
        match target {
            Some(path) => {
                dependencies.push(Dependency::project(path.as_str()));
                targets.push(path);
            }
            None if is_own(aliases, specifier) => {
                dependencies.push(Dependency::project(specifier.as_str()));
            }
            None => dependencies.push(package(specifier)),
        }
    }
    (targets, dependencies)
}

/// Whether a specifier without a file still names a part of the project.
fn is_own(aliases: Option<&Aliases>, specifier: &str) -> bool {
    is_relative(specifier)
        // A root-absolute asset path; `//host/...` is a URL.
        || (specifier.starts_with('/') && !specifier.starts_with("//"))
        || specifier.starts_with("@/")
        || specifier.starts_with(['~', '#'])
        || aliases.is_some_and(|aliases| aliases.claims(specifier))
}

/// The package of a bare specifier: `lodash/fp` -> `lodash`, `@scope/x/y` -> `@scope/x`.
/// A URL or another scheme than `node:` keeps the whole specifier.
fn package(specifier: &str) -> Dependency {
    let prefixed = specifier.strip_prefix("node:");
    let module = prefixed.unwrap_or(specifier);
    if module.starts_with("//") || module.contains(':') {
        return Dependency::new(specifier, Origin::ThirdParty);
    }
    let segments = if module.starts_with('@') { 2 } else { 1 };
    let name = module
        .match_indices('/')
        .nth(segments - 1)
        .map_or(module, |(slash, _)| &module[..slash]);
    let origin = if prefixed.is_some() || origin::is_node_builtin(name) {
        Origin::BuiltIn
    } else {
        Origin::ThirdParty
    };
    Dependency::new(name, origin)
}

fn is_relative(specifier: &str) -> bool {
    matches!(specifier, "." | "..") || specifier.starts_with("./") || specifier.starts_with("../")
}

fn find_module(files: &BTreeSet<String>, path: &str) -> Option<String> {
    let existing = |candidate: &str| files.get(candidate).cloned();
    let with_extensions = |stem: &str| {
        SOURCE_EXTENSIONS
            .iter()
            .find_map(|ext| existing(&format!("{stem}.{ext}")))
    };

    existing(path)
        .or_else(|| {
            typescript_sources_of(path)
                .iter()
                .find_map(|candidate| existing(candidate))
        })
        .or_else(|| with_extensions(path))
        .or_else(|| with_extensions(&join(path, "index")))
}

/// ESM TypeScript writes the compiled name in imports: `./x.js` stands for `./x.ts` or `./x.tsx`,
/// `./x.mjs` for `./x.mts` and `./x.cjs` for `./x.cts`.
fn typescript_sources_of(path: &str) -> Vec<String> {
    if let Some(stem) = path.strip_suffix(".js") {
        vec![format!("{stem}.ts"), format!("{stem}.tsx")]
    } else if let Some(stem) = path.strip_suffix(".jsx") {
        vec![format!("{stem}.tsx")]
    } else if let Some(stem) = path.strip_suffix(".mjs") {
        vec![format!("{stem}.mts")]
    } else if let Some(stem) = path.strip_suffix(".cjs") {
        vec![format!("{stem}.cts")]
    } else {
        Vec::new()
    }
}
