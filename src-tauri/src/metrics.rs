//! Static metrics of every file of one project; no LLM call and no cache.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use serde::Serialize;

use crate::error::AppError;
use crate::modules::find_project;
use crate::parse::{
    Dependency, Dialect, FileInfo, FunctionMetric, Measure, Origin, analyze_project, go, read_utf8,
};
use crate::scan::{Language, Project, scan_repo};

/// Share of the project files, in percent, that an outlier value must reach.
const OUTLIER_PERCENTILE: usize = 95;
const TEST_FOLDERS: [&str; 2] = ["tests", "__tests__"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Outlier {
    Size,
    Longest,
    Complexity,
}

impl Outlier {
    const ALL: [Self; 3] = [Self::Size, Self::Longest, Self::Complexity];

    /// Smaller values are never outliers, however they rank in the project.
    fn minimum(self) -> u32 {
        match self {
            Self::Size => 300,
            Self::Longest => 60,
            Self::Complexity => 15,
        }
    }

    fn value(self, measure: &Measure) -> Option<u32> {
        let of = |function: &Option<FunctionMetric>| function.as_ref().map(|f| f.value);
        match self {
            Self::Size => Some(measure.code_lines),
            Self::Longest => of(&measure.longest),
            Self::Complexity => of(&measure.most_complex),
        }
    }

    /// The smallest outlier value among `files`, test files excluded; `None` without any value.
    fn threshold(self, files: &[FileInfo]) -> Option<u32> {
        let mut values: Vec<u32> = files
            .iter()
            .filter(|file| !is_test_file(&file.path))
            .filter_map(|file| self.value(file.metrics.as_ref()?))
            .collect();
        values.sort_unstable();
        // Nearest rank.
        let rank = (values.len() * OUTLIER_PERCENTILE).div_ceil(100);
        let percentile = *values.get(rank.checked_sub(1)?)?;
        Some(percentile.max(self.minimum()))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMetrics {
    path: String,
    /// `None` for a file that was not parsed.
    metrics: Option<Measure>,
    /// Paths of the project files that import this one, sorted. `None` for a file that was not
    /// parsed, and for C# and Go, where files of one namespace or package do not import each other.
    used_by: Option<Vec<String>>,
    /// `None` for a file that was not parsed.
    dependencies: Option<Vec<Dependency>>,
    outliers: Vec<Outlier>,
}

/// Names under which the packages of a repo are imported; for Go the module path.
type PackageNames = BTreeSet<(Language, String)>;

fn package_key(language: Language, name: &str) -> (Language, String) {
    let name = match language {
        Language::Python => name.to_ascii_lowercase().replace(['-', '.'], "_"),
        Language::Rust => name.replace('-', "_"),
        Language::Dotnet | Language::Typescript | Language::Go | Language::Other => {
            name.to_string()
        }
    };
    (language, name)
}

fn language_of(dialect: Dialect) -> Language {
    match dialect {
        Dialect::Python => Language::Python,
        Dialect::TypeScript | Dialect::Tsx | Dialect::JavaScript => Language::Typescript,
        Dialect::CSharp => Language::Dotnet,
        Dialect::Rust => Language::Rust,
        Dialect::Go => Language::Go,
    }
}

fn is_test_file(path: &str) -> bool {
    let (folders, name) = path.rsplit_once('/').unwrap_or(("", path));
    folders.split('/').any(|folder| {
        TEST_FOLDERS
            .iter()
            .any(|test| folder.eq_ignore_ascii_case(test))
    }) || (name.starts_with("test_") && name.ends_with(".py"))
        || name.ends_with("_test.go")
        || name.ends_with("Tests.cs")
        || name.contains(".test.")
        || name.contains(".spec.")
}

/// Whether the import `name` belongs to one of `packages`. Go imports packages below a module path
/// and C# namespaces below a project name, so both also match by prefix.
fn is_sibling(packages: &PackageNames, language: Language, name: &str) -> bool {
    let separator = match language {
        Language::Go => '/',
        Language::Dotnet => '.',
        Language::Python | Language::Rust | Language::Typescript | Language::Other => {
            return packages.contains(&package_key(language, name));
        }
    };
    packages.iter().any(|(of, package)| {
        *of == language
            && name
                .strip_prefix(package.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(separator))
    })
}

/// The files that import each file, in the order of `files`.
fn importers(files: &[FileInfo]) -> HashMap<String, Vec<String>> {
    let mut importers: HashMap<String, Vec<String>> = HashMap::new();
    for file in files {
        for imported in &file.imports {
            importers
                .entry(imported.clone())
                .or_default()
                .push(file.path.clone());
        }
    }
    importers
}

fn mark_siblings(dependencies: &mut [Dependency], language: Language, packages: &PackageNames) {
    for dependency in dependencies {
        // A Go module path without a dot looks like the standard library.
        let external = dependency.origin == Origin::ThirdParty
            || (language == Language::Go && dependency.origin == Origin::BuiltIn);
        if external && is_sibling(packages, language, &dependency.name) {
            dependency.origin = Origin::Project;
        }
    }
}

fn outliers_of(file: &FileInfo, thresholds: &[(Outlier, Option<u32>)]) -> Vec<Outlier> {
    let Some(measure) = file.metrics.as_ref().filter(|_| !is_test_file(&file.path)) else {
        return Vec::new();
    };
    thresholds
        .iter()
        .filter(|(kind, threshold)| {
            kind.value(measure)
                .zip(*threshold)
                .is_some_and(|(value, threshold)| value >= threshold)
        })
        .map(|&(kind, _)| kind)
        .collect()
}

/// One entry per file, in the order of `files`. `packages` are the other packages of the repo: an
/// import of one of them is a project dependency, not a third-party one.
fn summarize(files: Vec<FileInfo>, packages: &PackageNames) -> Vec<FileMetrics> {
    let thresholds = Outlier::ALL.map(|kind| (kind, kind.threshold(&files)));
    let mut importers = importers(&files);
    files
        .into_iter()
        .map(|file| {
            let outliers = outliers_of(&file, &thresholds);
            let parsed = Dialect::from_path(&file.path).filter(|_| file.metrics.is_some());
            let used_by = parsed
                .filter(|dialect| !matches!(dialect, Dialect::CSharp | Dialect::Go))
                .map(|_| importers.remove(&file.path).unwrap_or_default());
            let dependencies = parsed.map(|dialect| {
                let mut dependencies = file.dependencies;
                mark_siblings(&mut dependencies, language_of(dialect), packages);
                dependencies
            });
            FileMetrics {
                path: file.path,
                metrics: file.metrics,
                used_by,
                dependencies,
                outliers,
            }
        })
        .collect()
}

fn other_packages(repo: &Path, projects: &[Project], own_id: &str) -> PackageNames {
    projects
        .iter()
        .filter(|project| project.id != own_id && !project.sample)
        .filter_map(|project| {
            if project.language != Language::Go {
                return Some(package_key(project.language, &project.name));
            }
            // The id of a Go project is its `go.mod`; the name is only the last path segment.
            let manifest = read_utf8(&repo.join(&project.id))?;
            Some(package_key(project.language, go::module_path(&manifest)?))
        })
        .collect()
}

fn project_metrics(repo: &Path, project_id: &str) -> Result<Vec<FileMetrics>, AppError> {
    let project = find_project(repo, project_id)?;
    let packages = other_packages(repo, &scan_repo(repo)?.projects, &project.id);
    let structure = analyze_project(repo, &project.files).map_err(AppError::Invalid)?;
    Ok(summarize(structure.files, &packages))
}

#[tauri::command]
pub async fn file_metrics(
    repo_path: String,
    project_id: String,
) -> Result<Vec<FileMetrics>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        project_metrics(Path::new(&repo_path), &project_id)
    })
    .await
    .map_err(|e| AppError::Platform("Measuring did not finish".into(), e.into()))?
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::*;

    fn function(value: u32) -> Option<FunctionMetric> {
        Some(FunctionMetric {
            name: "f".into(),
            line: 1,
            value,
        })
    }

    fn file(path: &str, code_lines: u32, longest: u32, complexity: u32) -> FileInfo {
        FileInfo {
            path: path.into(),
            metrics: Some(Measure {
                code_lines,
                longest: function(longest),
                most_complex: function(complexity),
            }),
            ..FileInfo::default()
        }
    }

    fn importing(path: &str, imports: &[&str]) -> FileInfo {
        FileInfo {
            imports: imports.iter().map(|to| to.to_string()).collect(),
            ..file(path, 1, 1, 1)
        }
    }

    fn outliers(files: Vec<FileInfo>) -> Vec<(String, Vec<Outlier>)> {
        summarize(files, &PackageNames::new())
            .into_iter()
            .filter(|f| !f.outliers.is_empty())
            .map(|f| (f.path, f.outliers))
            .collect()
    }

    /// `count` files with the values 1, 2, ... times the step of each metric.
    fn ramp(count: u32) -> Vec<FileInfo> {
        (1..=count)
            .map(|i| file(&format!("f{i:03}.ts"), i * 100, i * 10, i * 5))
            .collect()
    }

    #[test]
    fn outliers_reach_the_95th_percentile() {
        let all = vec![Outlier::Size, Outlier::Longest, Outlier::Complexity];
        // Nearest rank of 40 values is the 38th.
        assert_eq!(
            outliers(ramp(40)),
            ["f038.ts", "f039.ts", "f040.ts"].map(|p| (p.to_string(), all.clone()))
        );
    }

    #[test]
    fn a_value_below_the_minimum_is_no_outlier() {
        assert_eq!(outliers(vec![file("a.ts", 299, 59, 14)]), []);
        assert_eq!(
            outliers(vec![file("a.ts", 300, 59, 15)]),
            [("a.ts".to_string(), vec![Outlier::Size, Outlier::Complexity])]
        );
    }

    #[test]
    fn test_files_are_no_outliers_and_do_not_enter_the_percentile() {
        let tests = [
            "tests/a.py",
            "src/__tests__/a.ts",
            "src/test_a.py",
            "pkg/a_test.go",
            "src/a.test.tsx",
            "a.spec.js",
            "App/UserTests.cs",
        ];
        let mut files = vec![file("src/main.ts", 400, 1, 1)];
        files.extend(tests.map(|path| file(path, 9000, 900, 90)));
        assert_eq!(
            outliers(files),
            [("src/main.ts".to_string(), vec![Outlier::Size])]
        );
        for path in ["src/contest.py", "src/latest.ts", "testsuite/a.ts"] {
            assert!(!is_test_file(path), "{path}");
        }
    }

    #[test]
    fn a_file_without_functions_does_not_lower_the_function_percentile() {
        let mut files = ramp(20);
        files.extend((0..100).map(|i| FileInfo {
            metrics: Some(Measure::default()),
            ..file(&format!("g{i}.ts"), 0, 0, 0)
        }));
        let longest: Vec<String> = outliers(files)
            .into_iter()
            .filter(|(_, kinds)| kinds.contains(&Outlier::Longest))
            .map(|(path, _)| path)
            .collect();
        assert_eq!(longest, ["f019.ts", "f020.ts"]);
    }

    #[test]
    fn used_by_inverts_the_imports() {
        let result = summarize(
            vec![
                importing("a.ts", &["c.ts"]),
                importing("b.ts", &["c.ts"]),
                importing("c.ts", &[]),
            ],
            &PackageNames::new(),
        );
        assert_eq!(result[0].used_by, Some(vec![]));
        assert_eq!(result[2].used_by, Some(vec!["a.ts".into(), "b.ts".into()]));
    }

    #[test]
    fn used_by_is_none_for_csharp_and_go() {
        let result = summarize(
            vec![importing("A.cs", &["b.go"]), importing("b.go", &["A.cs"])],
            &PackageNames::new(),
        );
        for entry in result {
            assert_eq!(entry.used_by, None, "{}", entry.path);
            assert_eq!(entry.dependencies, Some(vec![]), "{}", entry.path);
        }
    }

    #[test]
    fn a_file_that_was_not_parsed_has_nulls() {
        let vue = FileInfo {
            path: "a.vue".into(),
            ..FileInfo::default()
        };
        let result = summarize(vec![vue], &PackageNames::new());
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            json!([{"path": "a.vue", "metrics": null, "usedBy": null, "dependencies": null, "outliers": []}])
        );
    }

    #[test]
    fn serialized_names_match_the_frontend_types() {
        let result = summarize(vec![file("a.ts", 300, 60, 15)], &PackageNames::new());
        let f = json!({"name": "f", "line": 1, "value": 60});
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            json!([{
                "path": "a.ts",
                "metrics": {"codeLines": 300, "longest": f, "mostComplex": {"name": "f", "line": 1, "value": 15}},
                "usedBy": [],
                "dependencies": [],
                "outliers": ["size", "longest", "complexity"],
            }])
        );
    }

    #[test]
    fn a_monorepo_package_becomes_a_project_dependency() {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in [
            ("web/package.json", r#"{"name":"@acme/web"}"#),
            ("web/a.ts", ""),
            ("ui/package.json", r#"{"name":"@acme/ui"}"#),
            ("ui/b.ts", ""),
            ("core/Cargo.toml", "[package]\nname = \"acme-core\""),
            ("core/src/lib.rs", ""),
        ] {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let projects = scan_repo(dir.path()).unwrap().projects;
        let packages = other_packages(dir.path(), &projects, "web/package.json");
        let third_party = |name: &str| Dependency {
            name: name.into(),
            origin: Origin::ThirdParty,
        };
        let origins = |path: &str, names: &[&str]| -> Vec<Origin> {
            let info = FileInfo {
                dependencies: names.iter().copied().map(third_party).collect(),
                ..file(path, 1, 1, 1)
            };
            summarize(vec![info], &packages)
                .into_iter()
                .filter_map(|f| f.dependencies)
                .flatten()
                .map(|d| d.origin)
                .collect()
        };

        // The own name stays, and a package of another language does not match.
        assert_eq!(
            origins("web/a.ts", &["@acme/ui", "@acme/web", "acme-core", "react"]),
            [
                Origin::Project,
                Origin::ThirdParty,
                Origin::ThirdParty,
                Origin::ThirdParty
            ]
        );
        assert_eq!(origins("web/x.rs", &["acme_core"]), [Origin::Project]);
    }

    #[test]
    fn go_and_dotnet_sibling_packages_are_project_dependencies() {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in [
            ("app/go.mod", "module github.com/acme/app\n"),
            ("app/a.go", "package a\n"),
            ("lib/go.mod", "module github.com/acme/lib/v2\n"),
            ("lib/b.go", "package b\n"),
            ("Acme.App/Acme.App.csproj", "<Project />"),
            ("Acme.App/A.cs", ""),
            ("Acme.Core/Acme.Core.csproj", "<Project />"),
            ("Acme.Core/B.cs", ""),
        ] {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let projects = scan_repo(dir.path()).unwrap().projects;
        let origins = |own: &str, path: &str, names: &[&str]| -> Vec<Origin> {
            let info = FileInfo {
                dependencies: names
                    .iter()
                    .map(|&name| Dependency {
                        name: name.into(),
                        origin: Origin::ThirdParty,
                    })
                    .collect(),
                ..file(path, 1, 1, 1)
            };
            summarize(vec![info], &other_packages(dir.path(), &projects, own))
                .into_iter()
                .filter_map(|f| f.dependencies)
                .flatten()
                .map(|d| d.origin)
                .collect()
        };
        use Origin::{Project, ThirdParty};

        assert_eq!(
            origins(
                "app/go.mod",
                "app/a.go",
                &[
                    "github.com/acme/lib/v2",
                    "github.com/acme/lib/v2/store",
                    "github.com/acme/lib/v2x",
                    "github.com/other/lib",
                ]
            ),
            [Project, Project, ThirdParty, ThirdParty]
        );
        assert_eq!(
            origins(
                "Acme.App/Acme.App.csproj",
                "Acme.App/A.cs",
                &["Acme.Core", "Acme.Core.Models", "Acme.Corelib"]
            ),
            [Project, Project, ThirdParty]
        );
    }

    #[test]
    fn metrics_come_from_the_files_of_the_project() {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in [
            ("package.json", "{}"),
            ("a.ts", "import { b } from './b';"),
            ("b.ts", "export const b = 1;"),
        ] {
            fs::write(dir.path().join(path), text).unwrap();
        }
        let result = project_metrics(dir.path(), "package.json").unwrap();
        assert_eq!(result[1].path, "b.ts");
        assert_eq!(result[1].used_by, Some(vec!["a.ts".into()]));
    }
}
