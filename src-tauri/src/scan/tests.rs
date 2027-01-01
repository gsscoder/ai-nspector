use super::*;

fn fixture(name: &str) -> Repo {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/scan")
        .join(name);
    scan_repo(&root).unwrap()
}

fn project(id: &str, name: &str, language: Language, root: &str, files: &[&str]) -> Project {
    Project {
        id: id.to_string(),
        name: name.to_string(),
        language,
        languages: vec![language],
        role: Role::Unknown,
        frameworks: Vec::new(),
        root: root.to_string(),
        files: files.iter().map(|f| f.to_string()).collect(),
        sample: false,
    }
}

/// The default prefix `.tmp` would make the repo a hidden folder.
fn temp_repo() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("scan-").tempdir().unwrap()
}

fn write_texts(root: &Path, files: &[(&str, &str)]) {
    for (file, text) in files {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

fn text_of(bytes: u64) -> String {
    "x".repeat(usize::try_from(bytes).unwrap())
}

/// Each file is just large enough for a doc to be suggested.
fn write_files(root: &Path, files: &[&str]) {
    let text = text_of(MIN_SUGGESTED_BYTES);
    let files: Vec<(&str, &str)> = files.iter().map(|&file| (file, text.as_str())).collect();
    write_texts(root, &files);
}

/// The scan of a temporary repo made of `files`.
fn scan_of(files: &[&str]) -> Repo {
    let dir = temp_repo();
    write_files(dir.path(), files);
    scan_repo(dir.path()).unwrap()
}

fn role_of(file_name: &str, text: &str) -> Role {
    scanned(file_name, text).role
}

fn frameworks_of(file_name: &str, text: &str) -> Vec<String> {
    scanned(file_name, text).frameworks
}

fn scanned(file_name: &str, text: &str) -> Project {
    let dir = temp_repo();
    let ext = if file_name.ends_with(".csproj") {
        "Program.cs"
    } else if file_name.ends_with(".json") {
        "a.ts"
    } else if file_name == "Cargo.toml" {
        "lib.rs"
    } else if file_name == "go.mod" {
        "a.go"
    } else {
        "a.py"
    };
    write_texts(dir.path(), &[(file_name, text), (ext, "x")]);
    scan_repo(dir.path()).unwrap().projects.remove(0)
}

#[test]
fn role_comes_from_manifest_content() {
    let react = r#"{ "devDependencies": { "react": "19" } }"#;
    assert_eq!(role_of("package.json", react), Role::Frontend);
    assert_eq!(
        role_of("package.json", r#"{ "dependencies": { "express": "5" } }"#),
        Role::Backend
    );
    assert_eq!(
        role_of(
            "pyproject.toml",
            "[project]\ndependencies = [\"FastAPI>=0.1\"]"
        ),
        Role::Backend
    );
    assert_eq!(role_of("requirements.txt", "Flask==3\n"), Role::Backend);
    assert_eq!(
        role_of("Cargo.toml", "[dependencies]\naxum = \"0.8\"\n"),
        Role::Backend
    );
    assert_eq!(
        role_of("Cargo.toml", "[dependencies]\nleptos = \"0.7\"\n"),
        Role::Frontend
    );
    assert_eq!(
        role_of(
            "A.csproj",
            r#"<Project Sdk="Microsoft.NET.Sdk.Web"></Project>"#
        ),
        Role::Backend
    );
    assert_eq!(
        role_of(
            "A.csproj",
            r#"<Project Sdk="Microsoft.NET.Sdk.BlazorWebAssembly"></Project>"#
        ),
        Role::Frontend
    );
}

#[test]
fn role_is_unknown_without_a_clear_signal() {
    assert_eq!(role_of("package.json", "not json"), Role::Unknown);
    assert_eq!(
        role_of("pyproject.toml", "[project]\nname = \"cli\"\n"),
        Role::Unknown
    );
    assert_eq!(
        role_of("A.csproj", r#"<Project Sdk="Microsoft.NET.Sdk"></Project>"#),
        Role::Unknown
    );
    assert_eq!(
        role_of("Cargo.toml", "[package]\nname = \"cli\"\n"),
        Role::Unknown
    );
}

#[test]
fn rust_role_reads_only_runtime_dependency_names() {
    for manifest in [
        "[package]\nname = \"rocket-league-stats\"\ndescription = \"poem generator\"\n",
        "[build-dependencies]\ntonic-build = \"0.12\"\n",
        "[dev-dependencies]\naxum = \"0.8\"\n",
    ] {
        assert_eq!(role_of("Cargo.toml", manifest), Role::Unknown, "{manifest}");
    }
    for (manifest, role) in [
        ("[dependencies]\naxum.workspace = true\n", Role::Backend),
        ("[dependencies.axum]\nversion = \"0.8\"\n", Role::Backend),
        (
            "[target.'cfg(unix)'.dependencies]\nyew = \"0.21\"\n",
            Role::Frontend,
        ),
    ] {
        assert_eq!(role_of("Cargo.toml", manifest), role, "{manifest}");
    }
}

#[test]
fn rust_role_reads_workspace_dependencies_and_renamed_packages() {
    for (manifest, role) in [
        ("[workspace.dependencies]\naxum = \"0.8\"\n", Role::Backend),
        (
            "[dependencies]\nweb = { package = \"axum\", version = \"0.8\" }\n",
            Role::Backend,
        ),
        // the key is only an alias: this `axum` is the `serde` package
        (
            "[dependencies]\naxum = { package = \"serde\" }\n",
            Role::Unknown,
        ),
        ("not toml [", Role::Unknown),
    ] {
        assert_eq!(role_of("Cargo.toml", manifest), role, "{manifest}");
    }
}

#[test]
fn go_role_reads_runtime_requirements_and_ignores_indirect_ones() {
    for (manifest, role) in [
        (
            "module m\n\nrequire github.com/gin-gonic/gin v1.10.0\n",
            Role::Backend,
        ),
        (
            "module m\n\nrequire (\n\t// web\n\tgithub.com/labstack/echo/v4 v4.12.0\n)\n",
            Role::Backend,
        ),
        (
            "module m\n\nrequire github.com/spf13/cobra v1.8.0 // cli\n",
            Role::Cli,
        ),
        (
            "module m\n\nrequire (\n\tgithub.com/spf13/cobra v1.8.0\n\tfyne.io/fyne/v2 v2.5.0\n)\n",
            Role::Desktop,
        ),
        (
            "module m\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0 // indirect\n)\n",
            Role::Unknown,
        ),
        (
            "module github.com/gin-gonic/gin\n\nreplace github.com/labstack/echo => ../echo\n",
            Role::Unknown,
        ),
        ("// require github.com/gin-gonic/gin v1\n", Role::Unknown),
        ("", Role::Unknown),
    ] {
        assert_eq!(role_of("go.mod", manifest), role, "{manifest}");
    }
}

#[test]
fn go_frameworks_match_module_paths_with_and_without_a_major_version() {
    for (path, name) in [
        ("github.com/gin-gonic/gin", "Gin"),
        ("github.com/labstack/echo/v4", "Echo"),
        ("github.com/gofiber/fiber/v2", "Fiber"),
        ("github.com/go-chi/chi/v5", "Chi"),
        ("google.golang.org/grpc", "gRPC"),
        ("github.com/spf13/cobra", "Cobra"),
        ("github.com/urfave/cli/v2", "urfave/cli"),
        ("github.com/wailsapp/wails/v2", "Wails"),
        ("fyne.io/fyne/v2", "Fyne"),
    ] {
        let manifest = format!("module m\n\nrequire {path} v1.0.0\n");
        assert_eq!(frameworks_of("go.mod", &manifest), vec![name], "{path}");
    }
}

#[test]
fn go_dependency_names_keep_the_path_and_drop_the_major_version() {
    let text = "module example.com/app\n\ngo 1.22\n\n\
            require github.com/gin-gonic/gin v1.10.0\n\
            require \"github.com/labstack/echo/v4\" v4.12.0 // web\n\n\
            require (\n\
            \tgoogle.golang.org/grpc v1.65.0\n\
            \t// a comment\n\
            \tgolang.org/x/sys v0.20.0 // indirect\n\
            )\n\n\
            replace github.com/spf13/cobra => ../cobra\n\
            exclude github.com/urfave/cli v1.0.0\n";

    assert_eq!(
        go_dependency_names(text),
        vec![
            "github.com/gin-gonic/gin",
            "github.com/labstack/echo",
            "google.golang.org/grpc"
        ]
    );
}

#[test]
fn desktop_role_comes_from_a_desktop_framework() {
    let tauri_app = r#"{ "dependencies": { "react": "19", "@tauri-apps/api": "2" } }"#;
    assert_eq!(role_of("package.json", tauri_app), Role::Desktop);
    assert_eq!(
        role_of(
            "package.json",
            r#"{ "devDependencies": { "electron": "33" } }"#
        ),
        Role::Desktop
    );
    assert_eq!(
        role_of(
            "Cargo.toml",
            "[dependencies]\ntauri = \"2\"\naxum = \"0.8\"\n"
        ),
        Role::Desktop
    );
    for marker in ["UseWPF", "UseWindowsForms", "UseMaui"] {
        let project = format!(
            r#"<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><{marker}>true</{marker}></PropertyGroup></Project>"#
        );
        assert_eq!(role_of("A.csproj", &project), Role::Desktop, "{marker}");
    }
    assert_eq!(
        frameworks_of("package.json", tauri_app),
        vec!["React", "Tauri"]
    );
}

#[test]
fn fullstack_role_comes_from_a_fullstack_framework_or_both_sides() {
    for package in ["next", "nuxt", "@sveltejs/kit", "@remix-run/react"] {
        let manifest = format!(r#"{{ "dependencies": {{ "{package}": "1" }} }}"#);
        assert_eq!(
            role_of("package.json", &manifest),
            Role::Fullstack,
            "{package}"
        );
    }
    assert_eq!(
        role_of(
            "package.json",
            r#"{ "dependencies": { "react": "19", "express": "5" } }"#
        ),
        Role::Fullstack
    );
    assert_eq!(
        role_of(
            "Cargo.toml",
            "[dependencies]\nyew = \"0.21\"\naxum = \"0.8\"\n"
        ),
        Role::Fullstack
    );
}

#[test]
fn cli_role_comes_from_a_command_line_framework_or_a_bin_field() {
    for (file_name, manifest) in [
        ("Cargo.toml", "[dependencies]\nclap = \"4\"\n"),
        ("requirements.txt", "click==8\n"),
        ("pyproject.toml", "[project]\ndependencies = [\"typer\"]\n"),
        (
            "package.json",
            r#"{ "dependencies": { "commander": "12" } }"#,
        ),
        ("package.json", r#"{ "dependencies": { "yargs": "17" } }"#),
        ("package.json", r#"{ "bin": { "tool": "cli.js" } }"#),
        ("package.json", r#"{ "bin": "cli.js", "dependencies": {} }"#),
    ] {
        assert_eq!(role_of(file_name, manifest), Role::Cli, "{manifest}");
    }
    assert_eq!(
        role_of(
            "package.json",
            r#"{ "bin": "cli.js", "dependencies": { "express": "5" } }"#
        ),
        Role::Backend
    );
}

#[test]
fn backend_role_includes_the_dotnet_worker_sdk() {
    let worker = r#"<Project Sdk="Microsoft.NET.Sdk.Worker"></Project>"#;
    assert_eq!(role_of("A.csproj", worker), Role::Backend);
    assert_eq!(frameworks_of("A.csproj", worker), vec!["Worker Service"]);
}

#[test]
fn library_role_needs_an_explicit_dotnet_output_type() {
    let library = r#"<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
            <OutputType>Library</OutputType><UseWPF>true</UseWPF></PropertyGroup></Project>"#;
    assert_eq!(role_of("A.csproj", library), Role::Library);
    assert_eq!(frameworks_of("A.csproj", library), vec!["WPF"]);
    let exe = r#"<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
            <OutputType>Exe</OutputType></PropertyGroup></Project>"#;
    assert_eq!(role_of("A.csproj", exe), Role::Unknown);
    assert_eq!(
        role_of("Cargo.toml", "[package]\nname = \"lib\"\n[lib]\n"),
        Role::Unknown
    );
}

#[test]
fn frameworks_are_display_names_sorted_and_unique() {
    let manifest = r#"{
            "dependencies": { "react": "19", "next": "15" },
            "devDependencies": { "react": "19", "express": "5" }
        }"#;
    assert_eq!(
        frameworks_of("package.json", manifest),
        vec!["Express", "Next.js", "React"]
    );
    assert_eq!(
        frameworks_of("Cargo.toml", "[dependencies]\nactix-web = \"4\"\n"),
        vec!["Actix Web"]
    );
    assert!(frameworks_of("package.json", r#"{ "dependencies": {} }"#).is_empty());
}

#[test]
fn python_dependencies_are_read_by_package_name() {
    let text = |lines: &[&str]| lines.join("\n");
    for (file_name, manifest, expected) in [
        (
            "requirements.txt",
            text(&[
                "# flask is not used",
                "-r base.txt",
                "-e .",
                "Flask-Cors==4",
                "django>=4 # web",
            ]),
            vec!["Django"],
        ),
        (
            "requirements.txt",
            text(&[
                "git+https://example.com/flask.git",
                "./flask",
                "  Flask [async] >=2 ; python_version>'3'",
            ]),
            vec!["Flask"],
        ),
        (
            "pyproject.toml",
            text(&[
                "[project]",
                "description = \"a flask and django service\"",
                "# uses fastapi",
            ]),
            vec![],
        ),
        (
            "pyproject.toml",
            text(&[
                "[project]",
                "dependencies = [\"FastAPI>=0.1\", \"requests\"]",
            ]),
            vec!["FastAPI"],
        ),
        (
            "pyproject.toml",
            text(&[
                "[project.optional-dependencies]",
                "web = [\"Flask_SQLAlchemy\", \"flask (>=2)\"]",
            ]),
            vec!["Flask"],
        ),
        (
            "pyproject.toml",
            text(&[
                "[tool.poetry.dependencies]",
                "python = \"^3.12\"",
                "Django = \"^5\"",
            ]),
            vec!["Django"],
        ),
        (
            "pyproject.toml",
            text(&["[project", "dependencies = [\"flask\"]"]),
            vec![],
        ),
    ] {
        assert_eq!(frameworks_of(file_name, &manifest), expected, "{manifest}");
    }
    assert_eq!(
        role_of("pyproject.toml", "[project]\ndescription = \"flask\"\n"),
        Role::Unknown
    );
}

#[test]
fn python_names_are_normalised_like_pep_503() {
    assert_eq!(
        requirement_name("Flask_SQL.Alchemy>=1").as_deref(),
        Some("flask-sql-alchemy")
    );
    assert_eq!(requirement_name("a__b--c").as_deref(), Some("a-b-c"));
    for line in [
        "",
        "# flask",
        "-r flask.txt",
        "--index-url https://x",
        "git+https://x/flask",
        "./flask",
    ] {
        assert_eq!(requirement_name(line), None, "{line}");
    }
}

#[test]
fn setup_files_match_whole_package_names_only() {
    for (file_name, manifest) in [
        (
            "setup.py",
            "setup(install_requires=['clickhouse-driver', 'flask-cors>=3'])",
        ),
        ("setup.py", "setup(classifiers=['Framework :: Django'])"),
        (
            "setup.cfg",
            "[metadata]\nclassifiers =\n    Framework :: Django :: 4.2\n",
        ),
        ("Pipfile", "[packages]\nclickhouse_driver = \"*\"\n"),
    ] {
        assert_eq!(role_of(file_name, manifest), Role::Unknown, "{manifest}");
        assert!(frameworks_of(file_name, manifest).is_empty(), "{manifest}");
    }
    for (file_name, manifest, framework) in [
        ("setup.py", "setup(install_requires=['Click>=8'])", "Click"),
        (
            "setup.cfg",
            "[options]\ninstall_requires =\n    Flask_Cors\n    django>=4\n",
            "Django",
        ),
        ("Pipfile", "[packages]\nTyper = \"*\"\n", "Typer"),
    ] {
        assert_eq!(
            frameworks_of(file_name, manifest)
                .first()
                .map(String::as_str),
            Some(framework),
            "{manifest}"
        );
    }
}

#[test]
fn requirements_file_with_a_byte_order_mark_keeps_its_first_requirement() {
    assert_eq!(
        frameworks_of("requirements.txt", "\u{feff}Flask==3\npytest\n"),
        vec!["Flask"]
    );
}

#[test]
fn fixture_role_comes_from_any_folder_segment_of_the_manifest() {
    let dir = temp_repo();
    let react = r#"{ "dependencies": { "react": "19" } }"#;
    for folder in [
        "examples/web",
        "tests/Fixtures/a",
        "pkg/__fixtures__",
        "TestData",
        "docs/samples/x/y",
        "examples/tests",
        "my-examples",
        "sample",
    ] {
        write_texts(
            dir.path(),
            &[
                (&format!("{folder}/package.json"), react),
                (&format!("{folder}/a.ts"), "x"),
            ],
        );
    }

    let found: Vec<(String, Role, Vec<String>)> = scan_repo(dir.path())
        .unwrap()
        .projects
        .into_iter()
        .map(|p| (p.root, p.role, p.frameworks))
        .collect();

    let react_names = vec!["React".to_string()];
    assert_eq!(
        found,
        vec![
            ("TestData".to_string(), Role::Fixture, react_names.clone()),
            (
                "docs/samples/x/y".to_string(),
                Role::Fixture,
                react_names.clone()
            ),
            (
                "examples/tests".to_string(),
                Role::Fixture,
                react_names.clone()
            ),
            (
                "examples/web".to_string(),
                Role::Fixture,
                react_names.clone()
            ),
            (
                "my-examples".to_string(),
                Role::Frontend,
                react_names.clone()
            ),
            (
                "pkg/__fixtures__".to_string(),
                Role::Fixture,
                react_names.clone()
            ),
            ("sample".to_string(), Role::Frontend, react_names.clone()),
            ("tests/Fixtures/a".to_string(), Role::Fixture, react_names),
        ]
    );
}

#[test]
fn test_role_comes_from_folder_name_or_dotnet_test_sdk() {
    let test_sdk = r#"<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup>
            <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17" />
            </ItemGroup></Project>"#;
    assert_eq!(role_of("A.csproj", test_sdk), Role::Test);
    assert_eq!(
        role_of("A.csproj", r#"<Project Sdk="MSTest.Sdk/3.6.4"></Project>"#),
        Role::Test
    );
    let roles: Vec<(String, Role)> = scan_of(&[
        "app/pyproject.toml",
        "app/m.py",
        "tests/requirements.txt",
        "tests/t.py",
        "web/e2e/package.json",
        "web/e2e/a.ts",
        "src/Api.Tests/Api.Tests.csproj",
        "src/Api.Tests/T.cs",
        "latest/package.json",
        "latest/a.ts",
    ])
    .projects
    .into_iter()
    .map(|p| (p.id, p.role))
    .collect();
    assert_eq!(
        roles,
        vec![
            ("app/pyproject.toml".to_string(), Role::Unknown),
            ("latest/package.json".to_string(), Role::Unknown),
            ("src/Api.Tests/Api.Tests.csproj".to_string(), Role::Test),
            ("tests/requirements.txt".to_string(), Role::Test),
            ("web/e2e/package.json".to_string(), Role::Test),
        ]
    );
}

#[test]
fn root_projects_of_two_languages_get_their_own_roles() {
    let dir = temp_repo();
    write_texts(
        dir.path(),
        &[
            ("package.json", r#"{ "dependencies": { "vue": "3" } }"#),
            ("pyproject.toml", "[project]\ndependencies = [\"django\"]"),
            ("web.ts", "x"),
            ("app.py", "x"),
        ],
    );

    let roles: Vec<(Language, Role)> = scan_repo(dir.path())
        .unwrap()
        .projects
        .iter()
        .map(|p| (p.language, p.role))
        .collect();

    assert_eq!(
        roles,
        vec![
            (Language::Typescript, Role::Frontend),
            (Language::Python, Role::Backend)
        ]
    );
}

#[test]
fn python_fixture_has_one_project_per_manifest_folder() {
    let repo = fixture("python");
    assert_eq!(repo.name, "python");
    assert_eq!(
        repo.projects,
        vec![
            project(
                "pyproject.toml",
                "demo",
                Language::Python,
                "",
                &["app/__init__.py", "app/main.py", "tests/test_main.py"],
            ),
            project(
                "tools/setup.py",
                "tools",
                Language::Python,
                "tools",
                &["tools/run.py", "tools/setup.py"]
            ),
        ]
    );
}

#[test]
fn dotnet_fixture_has_one_project_per_csproj() {
    assert_eq!(
        fixture("dotnet").projects,
        vec![
            project(
                "src/Api/Api.csproj",
                "Api",
                Language::Dotnet,
                "src/Api",
                &["src/Api/Models/User.cs", "src/Api/Program.cs"],
            ),
            project(
                "src/Core/Core.csproj",
                "Core",
                Language::Dotnet,
                "src/Core",
                &["src/Core/Service.cs"]
            ),
        ]
    );
}

#[test]
fn ts_workspace_root_without_own_sources_is_not_a_project() {
    assert_eq!(
        fixture("ts-workspaces").projects,
        vec![
            project(
                "packages/api/package.json",
                "api",
                Language::Typescript,
                "packages/api",
                &["packages/api/index.js"],
            ),
            project(
                "packages/ui/package.json",
                "ui",
                Language::Typescript,
                "packages/ui",
                &["packages/ui/src/Button.tsx", "packages/ui/src/index.ts"],
            ),
        ]
    );
}

#[test]
fn mixed_fixture_uses_nearest_manifest_of_the_same_language_else_nearest_of_any() {
    assert_eq!(
        fixture("mixed").projects,
        vec![
            Project {
                // `loose.ts` is one of five files: exactly a fifth.
                languages: vec![Language::Python, Language::Typescript],
                ..project(
                    "pyproject.toml",
                    "mixed",
                    Language::Python,
                    "",
                    &[
                        "lib/util.py",
                        "loose.ts",
                        "scripts/tool.py",
                        "service/scripts/helper.py",
                        "web/tools/gen.py"
                    ],
                )
            },
            project(
                "service/Service.csproj",
                "Service",
                Language::Dotnet,
                "service",
                &["service/Program.cs"]
            ),
            project(
                "web/package.json",
                "web",
                Language::Typescript,
                "web",
                &["web/src/app.ts", "web/src/legacy/old.js"],
            ),
            project(
                "web/server/package.json",
                "server",
                Language::Typescript,
                "web/server",
                &["web/server/index.js"],
            ),
        ]
    );
}

#[test]
fn walk_skips_named_dirs_and_gitignored_files_without_git() {
    let dir = temp_repo();
    write_files(
        dir.path(),
        &[
            "kept.py",
            "ignored.py",
            "node_modules/dep/c.js",
            "dist/d.js",
            ".venv/e.py",
            ".code-probe/f.py",
            "__pycache__/h.py",
            ".hidden/i.py",
            "frontend/wailsjs/go/main/App.js",
            "frontend/wailsjs/runtime/package.json",
            "frontend/wailsjs/runtime/runtime.js",
        ],
    );
    fs::write(dir.path().join(".gitignore"), "ignored.py\n").unwrap();

    let repo = scan_repo(dir.path()).unwrap();

    assert_eq!(
        repo.projects,
        vec![project(
            OTHER_PROJECT_ID,
            OTHER_PROJECT_NAME,
            Language::Other,
            "",
            &["kept.py"]
        )]
    );
}

#[test]
fn walk_lists_hidden_files_and_ignore_file_entries_but_skips_hidden_dirs() {
    let dir = temp_repo();
    write_files(
        dir.path(),
        &[
            ".pnpmfile.cjs",
            "src/.eslintrc.js",
            "hidden-by-dot-ignore.py",
            "gitignored.py",
            ".git/hooks/a.py",
            ".hidden/b.py",
            "src/.cache/c.py",
        ],
    );
    fs::write(dir.path().join(".ignore"), "hidden-by-dot-ignore.py\n").unwrap();
    fs::write(dir.path().join(".gitignore"), "gitignored.py\n").unwrap();

    let repo = scan_repo(dir.path()).unwrap();

    assert_eq!(
        repo.projects[0].files,
        vec![
            ".pnpmfile.cjs",
            "hidden-by-dot-ignore.py",
            "src/.eslintrc.js"
        ]
    );
}

/// Every scanned source file of a repo made of `files`, sorted.
fn scanned_files(files: &[&str]) -> Vec<String> {
    let dir = temp_repo();
    write_files(dir.path(), files);
    let mut scanned: Vec<String> = scan_repo(dir.path())
        .unwrap()
        .projects
        .into_iter()
        .flat_map(|p| p.files)
        .collect();
    scanned.sort();
    scanned
}

#[test]
fn walk_enters_bin_of_a_node_cli_and_a_python_repo() {
    assert_eq!(
        scanned_files(&["package.json", "bin/cli.js", "src/index.js"]),
        vec!["bin/cli.js", "src/index.js"]
    );
    assert_eq!(
        scanned_files(&["pyproject.toml", "bin/run.py", "app.py"]),
        vec!["app.py", "bin/run.py"]
    );
}

#[test]
fn walk_skips_bin_and_obj_only_next_to_a_csproj() {
    assert_eq!(
        scanned_files(&[
            "web/Web.csproj",
            "web/Program.cs",
            "web/bin/Debug/a.cs",
            "web/obj/b.cs",
            "tools/bin/c.cs",
            "tools/obj/d.cs",
        ]),
        vec!["tools/bin/c.cs", "tools/obj/d.cs", "web/Program.cs"]
    );
}

#[test]
fn walk_skips_target_only_next_to_a_cargo_toml() {
    assert_eq!(
        scanned_files(&[
            "Cargo.toml",
            "src/main.rs",
            "src/bin/tool.rs",
            "target/debug/build.rs",
            "scripts/target/gen.py",
        ]),
        vec!["scripts/target/gen.py", "src/bin/tool.rs", "src/main.rs"]
    );
}

#[test]
fn source_extensions_agree_between_scan_and_parse() {
    let cases = [
        ("a.py", Some(Language::Python)),
        ("a.pyi", Some(Language::Python)),
        ("a.cs", Some(Language::Dotnet)),
        ("a.razor", Some(Language::Dotnet)),
        ("a.ts", Some(Language::Typescript)),
        ("a.mts", Some(Language::Typescript)),
        ("a.cts", Some(Language::Typescript)),
        ("a.tsx", Some(Language::Typescript)),
        ("a.js", Some(Language::Typescript)),
        ("a.jsx", Some(Language::Typescript)),
        ("a.mjs", Some(Language::Typescript)),
        ("a.cjs", Some(Language::Typescript)),
        ("a.vue", Some(Language::Typescript)),
        ("a.svelte", Some(Language::Typescript)),
        ("a.rs", Some(Language::Rust)),
        ("a.go", Some(Language::Go)),
        ("a.cshtml", None),
        ("a.txt", None),
        ("Makefile", None),
    ];
    for (file_name, language) in cases {
        assert_eq!(source_language(file_name), language, "{file_name}");
    }
}

#[test]
fn vue_svelte_and_razor_files_are_listed_with_their_stack() {
    let dir = temp_repo();
    write_files(
        dir.path(),
        &[
            "web/package.json",
            "web/App.vue",
            "web/Page.svelte",
            "app/App.csproj",
            "app/Index.razor",
        ],
    );

    let projects = scan_repo(dir.path()).unwrap().projects;

    assert_eq!(projects[0].files, vec!["app/Index.razor"]);
    assert_eq!(projects[1].files, vec!["web/App.vue", "web/Page.svelte"]);
    let analyzed = crate::parse::analyze_project(dir.path(), &projects[1].files).unwrap();
    assert_eq!(analyzed.files.len(), 2);
    assert!(
        analyzed
            .files
            .iter()
            .all(|f| f.symbols.is_empty() && f.imports.is_empty())
    );
}

#[test]
fn manifest_names_cover_python_and_deno_conventions() {
    let kind = manifest_kind;
    assert_eq!(kind("requirements.txt", ""), Some((Language::Python, 3)));
    assert_eq!(
        kind("requirements-dev.txt", ""),
        Some((Language::Python, 4))
    );
    assert_eq!(
        kind("base.txt", "requirements"),
        Some((Language::Python, 4))
    );
    assert_eq!(
        kind("base.txt", "svc/requirements"),
        Some((Language::Python, 4))
    );
    assert_eq!(kind("base.txt", "docs"), None);
    assert_eq!(kind("requirements-dev.md", ""), None);
    assert_eq!(kind("setup.cfg", ""), Some((Language::Python, 2)));
    assert_eq!(kind("Pipfile", ""), Some((Language::Python, 2)));
    assert_eq!(kind("deno.json", ""), Some((Language::Typescript, 1)));
    assert_eq!(kind("deno.jsonc", ""), Some((Language::Typescript, 1)));
    assert_eq!(kind("tsconfig.json", ""), None);
}

#[test]
fn requirements_folder_file_owns_the_sources_of_the_folder_above() {
    let projects = scan_of(&["svc/requirements/base.txt", "svc/app.py", "other/b.py"]).projects;

    assert_eq!(projects[0].id, "svc/requirements/base.txt");
    assert_eq!(projects[0].root, "svc");
    assert_eq!(projects[0].files, vec!["svc/app.py"]);
    assert_eq!(projects[1].id, OTHER_PROJECT_ID);
    assert_eq!(projects[1].files, vec!["other/b.py"]);
}

#[test]
fn manifest_priority_picks_one_project_per_folder() {
    for (files, id, sources) in [
        (
            &["pyproject.toml", "setup.py", "m.py"][..],
            "pyproject.toml",
            &["m.py", "setup.py"][..],
        ),
        (
            &["requirements.txt", "Pipfile", "setup.py", "m.py"],
            "setup.py",
            &["m.py", "setup.py"],
        ),
        (
            &["requirements-dev.txt", "setup.cfg", "m.py"],
            "setup.cfg",
            &["m.py"],
        ),
        (
            &["deno.json", "package.json", "main.ts"],
            "package.json",
            &["main.ts"],
        ),
    ] {
        let projects = scan_of(files).projects;

        assert_eq!(projects.len(), 1, "{files:?}");
        assert_eq!(projects[0].id, id, "{files:?}");
        assert_eq!(projects[0].files, sources, "{files:?}");
    }
}

#[test]
fn requirements_txt_wins_over_requirements_variants_in_one_folder() {
    for variants in [
        &["app/requirements-dev.txt"][..],
        &["app/requirements/base.txt", "app/requirements/prod.txt"][..],
    ] {
        let dir = temp_repo();
        write_files(dir.path(), variants);
        write_files(dir.path(), &["app/main.py"]);
        fs::write(dir.path().join("app/requirements.txt"), "flask==3\n").unwrap();

        let projects = scan_repo(dir.path()).unwrap().projects;

        assert_eq!(projects.len(), 1, "{variants:?}");
        assert_eq!(projects[0].id, "app/requirements.txt", "{variants:?}");
        assert_eq!(projects[0].role, Role::Backend, "{variants:?}");
        assert_eq!(projects[0].frameworks, vec!["Flask"], "{variants:?}");
    }
}

#[test]
fn doc_named_text_files_in_a_requirements_folder_are_docs_not_manifests() {
    let repo = scan_of(&[
        "docs/requirements/README.txt",
        "docs/requirements/LICENSE.txt",
        "docs/requirements/NOTES.txt",
        "docs/conf.py",
    ]);

    assert_eq!(repo.projects.len(), 1);
    assert_eq!(repo.projects[0].id, OTHER_PROJECT_ID);
    assert_eq!(repo.docs.len(), 3);
}

#[test]
fn walk_ignores_gitignore_files_above_the_repo() {
    let dir = temp_repo();
    fs::write(dir.path().join(".gitignore"), "ignored.py\n").unwrap();
    let root = dir.path().join("repo");
    write_files(&root, &["kept.py", "ignored.py"]);

    let repo = scan_repo(&root).unwrap();

    assert_eq!(repo.projects[0].files, vec!["ignored.py", "kept.py"]);
}

#[test]
fn rs_files_attach_to_the_nearest_cargo_toml() {
    let projects = scan_of(&[
        "Cargo.toml",
        "src/main.rs",
        "crates/core/Cargo.toml",
        "crates/core/src/lib.rs",
    ])
    .projects;

    assert!(projects.iter().all(|p| p.language == Language::Rust));
    let found: Vec<(&str, Vec<&str>)> = projects
        .iter()
        .map(|p| (p.id.as_str(), p.files.iter().map(String::as_str).collect()))
        .collect();
    assert_eq!(
        found,
        vec![
            ("Cargo.toml", vec!["src/main.rs"]),
            ("crates/core/Cargo.toml", vec!["crates/core/src/lib.rs"]),
        ]
    );
}

#[test]
fn cargo_workspace_root_without_own_sources_is_not_a_project() {
    let ids: Vec<String> = scan_of(&["Cargo.toml", "crates/a/Cargo.toml", "crates/a/src/lib.rs"])
        .projects
        .into_iter()
        .map(|p| p.id)
        .collect();

    assert_eq!(ids, vec!["crates/a/Cargo.toml"]);
}

#[test]
fn go_mod_owns_the_go_files_below_it() {
    let dir = temp_repo();
    write_files(
        dir.path(),
        &["main.go", "internal/store/store.go", "cmd/tool/tool.go"],
    );
    fs::write(
        dir.path().join("go.mod"),
        "module example.com/tool/v2\n\nrequire github.com/spf13/cobra v1.8.0\n",
    )
    .unwrap();

    let projects = scan_repo(dir.path()).unwrap().projects;

    assert_eq!(projects.len(), 1);
    let found = &projects[0];
    assert_eq!(found.id, "go.mod");
    assert_eq!(found.name, "tool");
    assert_eq!(found.language, Language::Go);
    assert_eq!(found.languages, vec![Language::Go]);
    assert_eq!(found.role, Role::Cli);
    assert_eq!(found.frameworks, vec!["Cobra"]);
    assert_eq!(
        found.files,
        vec!["cmd/tool/tool.go", "internal/store/store.go", "main.go"]
    );
}

#[test]
fn walk_skips_vendor_only_next_to_a_go_mod() {
    assert_eq!(
        scanned_files(&[
            "go.mod",
            "main.go",
            "vendor/github.com/x/y/y.go",
            "svc/go.mod",
            "svc/svc.go",
            "svc/vendor/z.go",
            "tools/vendor/w.go",
        ]),
        vec!["main.go", "svc/svc.go", "tools/vendor/w.go"]
    );
    assert_eq!(
        scanned_files(&["pyproject.toml", "app.py", "vendor/a.py"]),
        vec!["app.py", "vendor/a.py"]
    );
}

#[test]
fn walk_skips_a_python_environment_with_any_name_at_any_depth() {
    assert_eq!(
        scanned_files(&[
            "pyproject.toml",
            "app.py",
            "venv/pyvenv.cfg",
            "venv/Lib/site-packages/dep/a.py",
            "backend/my-env/pyvenv.cfg",
            "backend/my-env/lib/b.py",
            "env/settings.py",
        ]),
        vec!["app.py", "env/settings.py"]
    );
}

#[test]
fn walk_skips_third_party_and_report_folders() {
    for folder in [
        "bower_components",
        "jspm_packages",
        "storybook-static",
        "lcov-report",
        "htmlcov",
        "site-packages",
        "__pypackages__",
        "_vendor",
        "wwwroot/lib",
    ] {
        assert_eq!(
            scanned_files(&["web/app.js", &format!("web/{folder}/dep/a.js")]),
            vec!["web/app.js"],
            "{folder}"
        );
    }
    assert_eq!(
        scanned_files(&["lib/a.js", "wwwroot/js/lib/b.js"]),
        vec!["lib/a.js", "wwwroot/js/lib/b.js"]
    );
}

#[test]
fn walk_skips_vendored_crates_but_not_a_forked_crate() {
    assert_eq!(
        scanned_files(&[
            "Cargo.toml",
            "src/lib.rs",
            "vendor/serde/.cargo-checksum.json",
            "vendor/serde/Cargo.toml",
            "vendor/serde/src/lib.rs",
            "vendor/fork/Cargo.toml",
            "vendor/fork/src/lib.rs",
        ]),
        vec!["src/lib.rs", "vendor/fork/src/lib.rs"]
    );
}

#[test]
fn walk_skips_generated_files_by_name_and_by_header() {
    let dir = temp_repo();
    write_files(dir.path(), &["app.js", "static/htmx.min.js", "api_pb2.py"]);
    fs::write(
        dir.path().join("query.go"),
        "// Code generated by sqlc. DO NOT EDIT.\n\npackage db\n",
    )
    .unwrap();

    let projects = scan_repo(dir.path()).unwrap().projects;

    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].files, vec!["app.js"]);
}

#[test]
fn go_work_alone_is_not_a_project() {
    let project_ids = |files: &[&str]| {
        scan_of(files)
            .projects
            .into_iter()
            .map(|p| p.id)
            .collect::<Vec<_>>()
    };

    assert_eq!(project_ids(&["go.work", "main.go"]), vec!["(other)"]);
    assert_eq!(
        project_ids(&["go.work", "a/go.mod", "a/a.go", "b/go.mod", "b/b.go"]),
        vec!["a/go.mod", "b/go.mod"]
    );
}

#[test]
fn go_module_in_testdata_is_a_fixture() {
    let projects = scan_of(&["testdata/app/go.mod", "testdata/app/main.go"]).projects;

    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].role, Role::Fixture);
}

#[test]
fn go_project_lists_another_language_from_a_fifth_of_its_files() {
    let projects = scan_of(&["go.mod", "a.go", "b.go", "c.go", "web/a.ts", "web/b.ts"]).projects;

    assert_eq!(projects.len(), 1);
    assert_eq!(
        projects[0].languages,
        vec![Language::Go, Language::Typescript]
    );
}

fn sources_of(counts: &[(Language, usize)]) -> Vec<SourceFile> {
    counts
        .iter()
        .flat_map(|&(language, count)| {
            (0..count).map(move |i| SourceFile {
                path: format!("{language:?}{i}"),
                language,
            })
        })
        .collect()
}

#[test]
fn languages_list_a_language_from_a_fifth_of_the_files() {
    let languages =
        |counts: &[(Language, usize)]| project_languages(Language::Python, &sources_of(counts));

    let below = languages(&[(Language::Python, 6), (Language::Typescript, 1)]);
    let at = languages(&[(Language::Python, 8), (Language::Typescript, 2)]);
    let above = languages(&[(Language::Python, 7), (Language::Typescript, 3)]);

    assert_eq!(below, vec![Language::Python]);
    assert_eq!(at, vec![Language::Python, Language::Typescript]);
    assert_eq!(above, vec![Language::Python, Language::Typescript]);
}

#[test]
fn languages_put_the_primary_first_then_most_files_then_enum_order() {
    let counts = [
        (Language::Python, 3),
        (Language::Dotnet, 3),
        (Language::Typescript, 5),
        (Language::Rust, 3),
    ];

    assert_eq!(
        project_languages(Language::Python, &sources_of(&counts)),
        vec![
            Language::Python,
            Language::Typescript,
            Language::Dotnet,
            Language::Rust
        ]
    );
    assert_eq!(
        project_languages(Language::Rust, &sources_of(&counts)),
        vec![
            Language::Rust,
            Language::Typescript,
            Language::Python,
            Language::Dotnet
        ]
    );
}

#[test]
fn languages_hold_the_primary_even_without_a_file_of_it() {
    let sources = sources_of(&[(Language::Typescript, 4)]);

    assert_eq!(
        project_languages(Language::Python, &sources),
        vec![Language::Python, Language::Typescript]
    );
}

#[test]
fn name_is_declared_by_the_manifest() {
    for (file_name, text, name) in [
        ("package.json", r#"{"name": "pkg"}"#, "pkg"),
        ("package.json", r#"{"name": "@scope/pkg"}"#, "@scope/pkg"),
        (
            "Cargo.toml",
            "[package]\nname = \"core-lib\"\n\n[dependencies]\nname = \"other\"\n",
            "core-lib",
        ),
        // Go: the last segment of the module path, without the major version.
        ("go.mod", "module example.com/foo\n", "foo"),
        ("go.mod", "module example.com/foo/v2\n\ngo 1.22\n", "foo"),
        (
            "go.mod",
            "// the app\nmodule \"example.com/foo\" // main\n",
            "foo",
        ),
        ("go.mod", "module `example.com/foo/v10`\n", "foo"),
        ("go.mod", "module foo\n", "foo"),
        ("go.mod", "module example.com/vault\n", "vault"),
        ("go.mod", "go 1.22\nmodule\texample.com/foo\n", "foo"),
        ("go.mod", "module (\n\texample.com/foo/v2\n)\n", "foo"),
        (
            "go.mod",
            "module (\n\t// path\n\n\t\"example.com/foo\" // main\n)\n",
            "foo",
        ),
        ("go.mod", "module example.com/foo // note\n", "foo"),
        // Python: the `project` table, then Poetry.
        (
            "pyproject.toml",
            "[project]\nname = \"pep621\"\n[tool.poetry]\nname = \"poetry\"\n",
            "pep621",
        ),
        (
            "pyproject.toml",
            "[tool.poetry]\nname = \"poetry\"\n",
            "poetry",
        ),
        (
            "pyproject.toml",
            "[project]\nname = \"\"\n[tool.poetry]\nname = \"poetry\"\n",
            "poetry",
        ),
    ] {
        assert_eq!(
            declared_name(file_name, text).as_deref(),
            Some(name),
            "{file_name}: {text}"
        );
    }
}

#[test]
fn name_is_absent_when_the_manifest_has_no_usable_name() {
    let absent = [
        ("package.json", r#"{"version": "1"}"#),
        ("package.json", r#"{"name": ""}"#),
        ("package.json", r#"{"name": "  "}"#),
        ("package.json", r#"{"name": 7}"#),
        ("package.json", "not json"),
        ("Cargo.toml", "[package]\nname = 7\n"),
        ("Cargo.toml", "[workspace]\nmembers = []\n"),
        ("Cargo.toml", "not = = toml"),
        ("pyproject.toml", "[project]\nname = \"\"\n"),
        ("pyproject.toml", "[build-system]\nrequires = []\n"),
        ("go.mod", "go 1.22\n"),
        ("go.mod", "module\n"),
        ("go.mod", "module \"\"\n"),
        ("go.mod", "module // note\n"),
        ("go.mod", "module (\n)\n"),
        ("go.mod", "module (\n\t// nothing\n)\n"),
        ("setup.py", "setup(name='x')"),
        ("requirements.txt", "name"),
        ("App.csproj", "<Project />"),
    ];

    for (file_name, text) in absent {
        assert_eq!(declared_name(file_name, text), None, "{file_name}: {text}");
    }
}

#[test]
fn project_name_is_the_declared_name_else_the_folder_name() {
    let dir = temp_repo();
    let files = [
        ("web/package.json", r#"{"name": "@scope/pkg"}"#),
        ("web/a.ts", "x"),
        ("Cargo.toml", "[package]\nname = \"core-lib\"\n"),
        ("src/lib.rs", "x"),
        ("tools/pyproject.toml", "[project]\nname = 3\n"),
        ("tools/a.py", "x"),
        ("svc/Svc.csproj", "<Project />"),
        ("svc/a.cs", "x"),
    ];
    write_texts(dir.path(), &files);

    let names: Vec<(String, String)> = scan_repo(dir.path())
        .unwrap()
        .projects
        .into_iter()
        .map(|p| (p.id, p.name))
        .collect();

    let pair = |id: &str, name: &str| (id.to_string(), name.to_string());
    assert_eq!(
        names,
        vec![
            pair("Cargo.toml", "core-lib"),
            pair("svc/Svc.csproj", "Svc"),
            pair("tools/pyproject.toml", "tools"),
            pair("web/package.json", "@scope/pkg"),
        ]
    );
}

#[test]
fn project_without_source_files_is_not_listed() {
    let dir = temp_repo();
    write_files(dir.path(), &["package.json", "App.sln", "README.md"]);

    assert!(scan_repo(dir.path()).unwrap().projects.is_empty());
}

fn docs_of(root: &Path) -> Vec<(String, bool)> {
    scan_repo(root)
        .unwrap()
        .docs
        .into_iter()
        .map(|d| (d.path, d.suggested))
        .collect()
}

fn doc(path: &str, suggested: bool) -> DocFile {
    DocFile {
        path: path.to_string(),
        size: MIN_SUGGESTED_BYTES,
        suggested,
    }
}

#[test]
fn doc_extensions_decide_which_files_are_docs() {
    for name in ["a.md", "a.MDX", "a.markdown", "a.rst", "a.adoc"] {
        assert!(is_doc(name), "{name}");
    }
    for name in ["a.py", "a.html", "README", "md", "notes.md.bak"] {
        assert!(!is_doc(name), "{name}");
    }
}

#[test]
fn txt_is_a_doc_only_with_a_doc_like_name() {
    for name in ["NOTES.txt", "notes.txt", "README.txt", "LICENSE.txt"] {
        assert!(is_doc(name), "{name}");
    }
    for name in ["requirements.txt", "CMakeLists.txt", "robots.txt"] {
        assert!(!is_doc(name), "{name}");
    }
}

#[test]
fn docs_list_the_allowed_hidden_folders_only() {
    let dir = temp_repo();
    write_files(
        dir.path(),
        &[
            ".github/CONTRIBUTING.md",
            ".github/ISSUE_TEMPLATE/bug.md",
            ".github/.secret.md",
            ".github/workflows/ci.py",
            ".agent-files/spec.md",
            ".cursor/rules/style.md",
            ".hidden/a.md",
            ".code-probe/overview.md",
            ".venv/lib/a.md",
            ".github/node_modules/a.md",
            "node_modules/dep/a.md",
            "dist/a.md",
            "ignored.md",
            ".cursor-old/a.md",
        ],
    );
    fs::write(dir.path().join(".gitignore"), "ignored.md\n").unwrap();

    let paths: Vec<String> = docs_of(dir.path())
        .into_iter()
        .map(|(path, _)| path)
        .collect();

    assert_eq!(
        paths,
        vec![
            ".agent-files/spec.md",
            ".cursor/rules/style.md",
            ".github/CONTRIBUTING.md",
            ".github/ISSUE_TEMPLATE/bug.md",
        ]
    );
}

#[test]
fn the_root_gitignore_applies_to_hidden_doc_folders() {
    let dir = temp_repo();
    write_files(dir.path(), &[".cursor/a.md", ".github/a.md"]);
    fs::write(dir.path().join(".gitignore"), ".cursor/\n").unwrap();

    assert_eq!(
        docs_of(dir.path()),
        vec![(".github/a.md".to_string(), false)]
    );
}

#[test]
fn doc_files_do_not_change_the_projects() {
    let repo = scan_of(&[
        "a.py",
        ".github/scripts/b.py",
        ".github/package.json",
        ".cursor/c.ts",
    ]);

    assert_eq!(repo.projects.len(), 1);
    assert_eq!(repo.projects[0].files, vec!["a.py"]);
}

#[test]
fn suggested_docs_are_the_overview_sources() {
    let dir = temp_repo();
    write_files(
        dir.path(),
        &[
            "web/package.json",
            "web/a.ts",
            "README.md",
            "ARCHITECTURE.md",
            "CLAUDE.md",
            "AGENTS.md",
            "docs/guide.md",
            "web/README.md",
            "web/DESIGN.md",
            ".agent-files/intent.md",
            ".cursor/rules/style.md",
            "CHANGELOG.md",
            "LICENSE.txt",
            "CODE_OF_CONDUCT.md",
            "SECURITY.md",
            "docs/api/routes.md",
            "web/docs/DESIGN.md",
            "other/README.md",
            "other/deep/README.md",
            "web/CHANGELOG.md",
            ".github/PULL_REQUEST_TEMPLATE.md",
            ".github/ISSUE_TEMPLATE/bug.md",
        ],
    );

    let (suggested, others): (Vec<_>, Vec<_>) = docs_of(dir.path())
        .into_iter()
        .partition(|(_, suggested)| *suggested);
    let paths =
        |docs: Vec<(String, bool)>| docs.into_iter().map(|(path, _)| path).collect::<Vec<_>>();

    assert_eq!(
        paths(suggested),
        vec![
            "README.md",
            "ARCHITECTURE.md",
            ".agent-files/intent.md",
            "web/DESIGN.md",
            "web/docs/DESIGN.md",
            "web/README.md",
            "AGENTS.md",
            "CLAUDE.md",
            "docs/guide.md",
            ".cursor/rules/style.md",
        ]
    );
    assert_eq!(
        paths(others),
        vec![
            "CHANGELOG.md",
            "CODE_OF_CONDUCT.md",
            "LICENSE.txt",
            "SECURITY.md",
            ".github/PULL_REQUEST_TEMPLATE.md",
            "other/README.md",
            "web/CHANGELOG.md",
            ".github/ISSUE_TEMPLATE/bug.md",
            "docs/api/routes.md",
            "other/deep/README.md",
        ]
    );
}

#[test]
fn docs_are_sorted_by_rank_then_depth_then_path() {
    let mut docs = vec![
        doc("z/deep/x.md", false),
        doc("docs/b.md", false),
        doc("a/x.md", false),
        doc("CHANGELOG.md", false),
        doc("docs/a.md", false),
        doc("README.md", false),
        doc("docs/api/x.md", false),
    ];

    rank_docs(&mut docs, &[]);

    let paths: Vec<&str> = docs.iter().map(|d| d.path.as_str()).collect();
    assert_eq!(
        paths,
        vec![
            "README.md",
            "docs/a.md",
            "docs/b.md",
            "CHANGELOG.md",
            "a/x.md",
            "docs/api/x.md",
            "z/deep/x.md",
        ]
    );
    assert_eq!(docs.iter().filter(|d| d.suggested).count(), 3);
}

#[test]
fn design_doc_words_match_whole_words_only() {
    for name in [
        "product_spec.md",
        "system-architecture.md",
        "API.Specification.md",
        "Design.md",
        "1 overview.md",
        "intent.md",
        "requirements.md",
        "mobile-PRD.md",
    ] {
        assert_eq!(suggestion_rank(&doc(name, false), &[]), Some(2), "{name}");
    }
    for name in [
        "inspector.md",
        "specs.md",
        "redesign.md",
        "ProductSpec.md",
        "spec/notes.md",
    ] {
        assert_eq!(suggestion_rank(&doc(name, false), &[]), None, "{name}");
    }
}

#[test]
fn design_docs_are_suggested_at_any_depth() {
    let doc = doc("a/b/c/d/auth-design.md", false);

    assert_eq!(suggestion_rank(&doc, &[]), Some(2));
}

#[test]
fn suggested_docs_are_sorted_by_rank_then_depth_then_path() {
    let mut docs: Vec<DocFile> = [
        "docs/a.md",
        "AGENTS.md",
        "web/CLAUDE.md",
        "web/README.md",
        "x/y/spec.md",
        "z/design.md",
        "README.md",
    ]
    .into_iter()
    .map(|path| doc(path, false))
    .collect();
    let web = project("web/package.json", "web", Language::Typescript, "web", &[]);

    rank_docs(&mut docs, &[web]);

    let paths: Vec<&str> = docs.iter().map(|d| d.path.as_str()).collect();
    assert_eq!(
        paths,
        vec![
            "README.md",
            "z/design.md",
            "x/y/spec.md",
            "web/README.md",
            "AGENTS.md",
            "web/CLAUDE.md",
            "docs/a.md",
        ]
    );
    assert!(docs.iter().all(|d| d.suggested));
}

#[test]
fn overlapping_rules_give_the_best_rank() {
    let roots = ["", "web"];
    for (path, rank) in [
        ("Readme.md", Some(1)),
        ("README-overview.md", Some(2)),
        ("web/README-design.md", Some(2)),
        ("docs/spec.md", Some(2)),
        ("README.de.md", Some(5)),
        ("README-dev.md", Some(5)),
        (".agent-files/notes.md", Some(5)),
        ("other/AGENTS.md", None),
        ("web/docs/guide.md", None),
    ] {
        assert_eq!(suggestion_rank(&doc(path, false), &roots), rank, "{path}");
    }
}

#[test]
fn templates_samples_and_fixtures_are_not_design_docs() {
    for path in [
        ".github/ISSUE_TEMPLATE/design.md",
        "examples/web/spec.md",
        "a/Samples/architecture.md",
        "tests/fixtures/app/overview.md",
        "testdata/prd.md",
        "x/__fixtures__/intent.md",
    ] {
        assert_eq!(suggestion_rank(&doc(path, false), &[""]), None, "{path}");
    }
}

#[test]
fn stub_docs_are_not_suggested() {
    let dir = temp_repo();
    let stub = text_of(MIN_SUGGESTED_BYTES - 1);
    let full = text_of(MIN_SUGGESTED_BYTES);
    write_texts(
        dir.path(),
        &[
            ("README.md", stub.as_str()),
            ("CLAUDE.md", "@AGENTS.md"),
            ("AGENTS.md", full.as_str()),
            ("docs/spec.md", stub.as_str()),
            (".cursor/a.md", stub.as_str()),
        ],
    );

    assert_eq!(
        docs_of(dir.path()),
        flags(&[
            ("AGENTS.md", true),
            ("CLAUDE.md", false),
            ("README.md", false),
            (".cursor/a.md", false),
            ("docs/spec.md", false),
        ])
    );
}

#[test]
fn doc_size_is_the_file_size_in_bytes() {
    let dir = temp_repo();
    fs::write(dir.path().join("README.md"), "12345").unwrap();

    assert_eq!(
        scan_repo(dir.path()).unwrap().docs,
        vec![DocFile {
            path: "README.md".to_string(),
            size: 5,
            suggested: false,
        }]
    );
}

fn owners(files: &[&str]) -> Vec<(String, Vec<String>)> {
    scan_of(files)
        .projects
        .into_iter()
        .map(|p| (p.id, p.files))
        .collect()
}

fn owner(id: &str, files: &[&str]) -> (String, Vec<String>) {
    (
        id.to_string(),
        files.iter().map(|f| f.to_string()).collect(),
    )
}

fn samples(files: &[&str]) -> Vec<(String, bool)> {
    scan_of(files)
        .projects
        .into_iter()
        .map(|p| (p.id, p.sample))
        .collect()
}

fn flags(items: &[(&str, bool)]) -> Vec<(String, bool)> {
    items.iter().map(|&(id, f)| (id.to_string(), f)).collect()
}

#[test]
fn test_data_without_its_own_manifest_leaves_the_real_project() {
    let projects = scan_of(&[
        "Cargo.toml",
        "src/lib.rs",
        "tests/fixtures/parse/a.py",
        "tests/fixtures/parse/b.cs",
    ])
    .projects;

    assert_eq!(projects.len(), 2);
    assert_eq!(projects[0].files, vec!["src/lib.rs"]);
    assert_eq!(projects[0].languages, vec![Language::Rust]);
    assert_eq!(
        projects[1],
        Project {
            id: "(test-data)".to_string(),
            name: "(test data)".to_string(),
            language: Language::Other,
            languages: vec![Language::Other],
            role: Role::Fixture,
            frameworks: Vec::new(),
            root: String::new(),
            files: vec![
                "tests/fixtures/parse/a.py".to_string(),
                "tests/fixtures/parse/b.cs".to_string(),
            ],
            sample: true,
        }
    );
}

#[test]
fn only_a_manifest_inside_the_test_data_folder_owns_its_files() {
    assert_eq!(
        owners(&[
            "package.json",
            "a.ts",
            "tests/fixtures/app/pyproject.toml",
            "tests/fixtures/app/loose.ts",
        ]),
        vec![
            owner("package.json", &["a.ts"]),
            owner(
                "tests/fixtures/app/pyproject.toml",
                &["tests/fixtures/app/loose.ts"]
            ),
        ]
    );
}

#[test]
fn test_data_and_other_files_are_separate_projects_in_that_order() {
    assert_eq!(
        owners(&["a.py", "testdata/b.py", "web/package.json", "web/c.ts",]),
        vec![
            owner("web/package.json", &["web/c.ts"]),
            owner("(test-data)", &["testdata/b.py"]),
            owner("(other)", &["a.py"]),
        ]
    );
}

#[test]
fn test_data_folders_match_in_any_case() {
    assert_eq!(
        owners(&[
            "go.mod",
            "m.go",
            "Fixtures/a.go",
            "x/__Fixtures__/b.go",
            "TestData/c.go"
        ]),
        vec![
            owner("go.mod", &["m.go"]),
            owner(
                "(test-data)",
                &["Fixtures/a.go", "TestData/c.go", "x/__Fixtures__/b.go"]
            ),
        ]
    );
}

#[test]
fn loose_files_in_samples_and_examples_stay_with_their_project() {
    assert_eq!(
        owners(&["package.json", "src/samples/a.ts", "examples/b.ts"]),
        vec![owner(
            "package.json",
            &["examples/b.ts", "src/samples/a.ts"]
        )]
    );
}

#[test]
fn fixture_projects_next_to_a_real_project_are_samples() {
    assert_eq!(
        samples(&[
            "package.json",
            "a.ts",
            "examples/web/package.json",
            "examples/web/b.ts",
            "tests/package.json",
            "tests/c.ts",
            "tests/fixtures/d.py",
            "tool.cs",
        ]),
        flags(&[
            ("examples/web/package.json", true),
            ("package.json", false),
            ("tests/package.json", false),
            ("(test-data)", true),
        ])
    );
}

#[test]
fn a_repo_of_only_fixtures_has_no_samples() {
    assert_eq!(
        samples(&[
            "examples/web/package.json",
            "examples/web/a.ts",
            "testdata/b.py"
        ]),
        flags(&[("examples/web/package.json", false), ("(test-data)", false)])
    );
}

#[test]
fn other_files_alone_do_not_make_fixtures_samples() {
    assert_eq!(
        samples(&[
            "examples/web/package.json",
            "examples/web/a.ts",
            "testdata/b.py",
            "c.py",
        ]),
        flags(&[
            ("examples/web/package.json", false),
            ("(test-data)", false),
            ("(other)", false),
        ])
    );
}

#[test]
fn a_readme_of_a_sample_is_listed_but_not_suggested() {
    let dir = temp_repo();
    write_files(
        dir.path(),
        &[
            "package.json",
            "a.ts",
            "tests/fixtures/app/package.json",
            "tests/fixtures/app/b.ts",
            "tests/fixtures/app/README.md",
        ],
    );

    assert_eq!(
        docs_of(dir.path()),
        vec![("tests/fixtures/app/README.md".to_string(), false)]
    );
}

#[test]
fn scan_rejects_a_path_that_is_not_a_directory() {
    let dir = temp_repo();
    let error = scan_repo(&dir.path().join("missing"))
        .unwrap_err()
        .to_string();

    assert!(error.contains("is not a directory"), "{error}");
}
