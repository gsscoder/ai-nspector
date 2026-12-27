# AI-nspector

![version](https://img.shields.io/badge/version-0.40.5-blue)

An AI-powered code inspector for desktop. Use it on your own repository or to explore a new one. More and more code is AI-generated, and this app helps you see what is in it and what to improve.

Open a repository. The app finds its projects, asks an LLM to split a project into logical modules, and lets you read the files of each module. Then it reviews a module, or a selection of modules, for over-engineering or bugs, and turns the findings into a prompt that you copy into a coding agent (Claude Code, Codex). It also finds the LLM flows of a project, the places where the code calls a model, and reviews their prompts. Without an LLM, it shows the git changes, the metrics of each file and the files that direct coding agents.

![Demo](docs/demo.gif)

## Why

Tools exist that explain a repository (DeepWiki, Sourcegraph, Greptile) and tools that measure code health (CodeScene, SonarQube). Few tools judge over-engineering and AI-generated "slop". That is the goal of this project. Over-engineering and bug reviews are built; AI-slop detection comes later.

## How it works

```
Repo  →  Project  →  Module  →  File
```

| Level | Source | Notes |
|-------|--------|-------|
| **Repo** | The folder you open | Can hold several independent projects. An optional overview (`brief.md`, `overview.md`) describes the repo to the LLM. |
| **Project** | Manifest files (`package.json`, `.csproj`, `pyproject.toml`, `Cargo.toml`, `go.mod`, ...) | No AI. Fast, free, same result every run. Each project gets a role: backend, frontend, desktop, fullstack, library, cli, fixture, test or unknown. |
| **Module** | LLM | The LLM sees only structure: file list, imports and top-level symbols, plus the repo brief. It does not see source code bodies. Show modules as cards or as a graph of their imports. |
| **File** | Source file | Read-only view with syntax highlighting. "Open in editor" opens VS Code. |

- Import and symbol parsing supports **Python**, **C#**, **TypeScript / JavaScript**, **Rust** and **Go**.
- Every file has exactly one primary module. A file can also be a secondary file of other modules. Files the LLM leaves out go to an "Unassigned" module.
- Module and LLM flow results are cached in `<repo>/.ainspector/` (git-ignored automatically). The cache key is the git commit, plus a fingerprint of local changes. When the repo changes, the app shows an **Outdated** badge. It does not regenerate on its own.
- The scan respects `.gitignore`. It also skips third-party folders (for example `node_modules`, `site-packages`, Python environments), build output, and minified or generated files.
- The app sends a file from `.ainspector/` to the LLM only when the app wrote it and nothing changed it since. If the overview files changed, the app shows a warning and you must generate them again.

### Workspace

- The left sidebar lists your repositories. Several can be open at once, and each one keeps its place when you switch. The `...` menu of a repository sets its name, icon, color and category, closes it when it is open, or removes it from the list. The app never deletes the folder.
- Drag a repository onto another one to group them in a category. The LLM can suggest the category name. To turn this off, use **Settings**. Drag repositories and categories to set their order.
- Hide the repository list with `Ctrl+B`. The icon rail stays, with the About and Settings buttons.
- The right sidebar has four panes: **Analyses**, **Tasks**, **Overview** and **Changes**. A mark on a pane icon shows running or waiting work, a failure or news that you did not see. When the sidebar is hidden, its button shows the most important mark. `Ctrl+L` shows or hides it.
- LLM work runs in the background. The **Tasks** pane shows the progress and the result of each task, and lets you cancel it. You can continue to use the app, also in another repository.
- When you close the window, the app stays in the tray and its tasks continue. To show the window again, select **Show App** in the tray menu. On Windows, you can also double-click the tray icon. To stop the app, select **Exit** in the tray menu.
- On a Linux desktop without a tray (for example GNOME without the AppIndicator extension), the app exits when you close the window.
- In release builds, a second start shows the window of the app that already runs.
- At the next start, the app restores the open repositories, your place in each one, the finished tasks and the window size.
- The app watches the active repository and reloads the visible views when files change on disk. A change never starts an LLM request.
- Move between visited screens with the arrow buttons, `Alt+Left` and `Alt+Right`, or the back and forward mouse buttons.
- Change the font size with `Ctrl` `+` and `Ctrl` `-`. `Ctrl` `0` resets it.

### Git changes

The **Changes** pane lists the changed files of a git repository, with their line counts. Select a file to see its diff against `HEAD`, unified or split. The branch menu switches to a local or remote branch. It is disabled while the repository has changed files or a waiting or running task. This is the only action that changes your files: the app does not stage, commit, discard, pull or push.

### File metrics

The module view shows the metrics of the selected file: code lines, longest function, most complex function (cognitive complexity), dependencies and the files that use it (not for C# and Go). Outliers in the project are marked, and you can sort the files by size or complexity. No AI.

### Agent context

The app lists the files that direct AI coding agents (for example `AGENTS.md`, `CLAUDE.md`, `.claude/`, `memory-bank/`, `.mcp.json`), in groups, with an estimate of their tokens (not for configuration files). It marks the files that an agent loads at start and the files that git ignores. Open it from the repository screen or the project menu in the title bar. A file that can hold secrets is covered until you select **Show content**. No AI.

### Languages and stacks

| Language | Manifests | Frameworks detected |
|----------|-----------|---------------------|
| **Python** | `pyproject.toml`, `setup.py`, `setup.cfg`, `Pipfile`, `requirements*.txt` | FastAPI, Flask, Django, Click, Typer |
| **.NET (C#)** | `*.csproj` | ASP.NET Core, Blazor WebAssembly, Worker Service, WPF, Windows Forms, .NET MAUI |
| **TypeScript / JavaScript** | `package.json`, `deno.json`, `deno.jsonc` | React, Vue, Svelte, Angular, Next.js, Nuxt, SvelteKit, Remix, Express, Fastify, NestJS, Hono, Koa, Tauri, Electron, Commander, Yargs |
| **Rust** | `Cargo.toml` | Leptos, Yew, Dioxus, Sycamore, Axum, Actix Web, Rocket, Warp, Poem, Tonic, Tauri, Clap |
| **Go** | `go.mod` | Gin, Echo, Fiber, Chi, gRPC, Cobra, urfave/cli, Wails, Fyne |

- Source files are parsed for imports and symbols by extension: `.py`, `.pyi`, `.cs`, `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.rs`, `.go`.
- The app reads frameworks from the manifest. The frameworks give the project role (backend, frontend, desktop, fullstack, cli). A folder name such as `tests` or `examples`, or a .NET test or library marker in a `.csproj`, gives the role test, fixture or library.
- Files under no known manifest form the `(other files)` project.
- A source file in a `fixtures`, `__fixtures__` or `testdata` folder belongs only to a manifest inside that folder. Without one, it goes to the `(test data)` project.
- Projects with the role fixture (also those in `examples` or `samples` folders) and `(test data)` are samples. They show in the collapsed list **Samples and test data**, not as cards. You cannot open or analyze them, and the repo overview does not include them as projects. If the repository has nothing else, apart from `(other files)`, they show as normal projects.

### Analyses

| Analysis | Finds |
|----------|-------|
| **Over-engineering** | Code that can do the same thing more directly: dead code, needless abstraction, pass-throughs, speculative flexibility. |
| **Bugs** | Defects with a concrete failure scenario: security, data, integration, concurrency, performance and more. |

You run analyses from the **Analyses** pane. Each row shows the last result of an analysis and has a button to run or cancel it. **Run all** at the top of the pane runs every analysis. One analysis per project runs at a time, the others wait in a queue. You can cancel each one.

- **Module analysis** (in a module) runs on all its files or only on the files you check.
- **Project analysis** (in a project) runs on all modules or only on the modules you check, one module after the other. Each analysis sends one LLM request per module.
- Before a run sends more than one LLM request, the app asks you to confirm it. To stop this question, select **Do not ask again**. The removal of a repository and the regeneration of an edited agent prompt have the same choice. To change it, open **Settings** > **Confirmations**.
- Both need the repo overview. Without one, the analysis waits and starts by itself when the overview is ready. You can cancel it while it waits.
- Select a row to limit the module badges and the reports to that analysis. Select it again to show all.
- The result is in the **Reports** tab. It shows each module as done, nothing found or failed. Reports are saved in `<repo>/.ainspector/` until you delete them.
- **Create agent prompt** turns a report into a prompt for a coding agent. The prompt lists the findings as proposals with their confidence and tells the agent to verify each one in the code before it changes anything. Edit it if needed, then copy it.

Both analyses review only. They never change your code.

### LLM flows

An LLM flow is one place where the code calls a model, plus all that goes into the call: system instructions, prompt templates, injected variables, tool definitions and the output schema.

- **Identify LLM flows** first searches the project files for LLM SDKs, endpoints and prompt files. No AI. Only the files it finds, the files that import them and the prompt files they name go to the LLM.
- For each flow, the app shows a summary, the tags (purpose, model and settings, output contract, input trust, tools, destination) and the prompt parts with their `file:line`. Prompt text that the code loads at runtime (database, config, prompt registry) is shown as an external source. It is never guessed.
- Each prompt text is checked against the source. A flow that rests on a guess is marked **uncertain**.
- **Analyze prompts** reviews the selected flow for prompt correctness (contradictions, output format against the code that reads the answer, placeholders, settings) and prompt design. Then press **Create agent prompt**. The report is saved with the other reports.
- Flows do not need modules.

### Privacy

- **Module identification** sends structure only (file paths, imports, symbols) and the repo brief. No source code.
- **Repo overview** sends the text of the documentation files that you select. Do not select files that hold secrets or internal URLs. When a repo has no documentation, you can confirm an overview inferred from the structure: file paths, manifest files and module names. No source code is sent.
- **Module and project analysis send the source code of the files in the analysis**, the project structure and the repo brief.
- **LLM flow identification sends the source code of the files that the search finds**, the files that import them, the prompt files they name, and the repo brief.
- **Flow analysis sends the selected flow and the source code of its files**, and the repo brief.
- **Create agent prompt** sends the findings and the file paths. No source code files.
- **Category names** send only the repository names.

Any OpenAI-compatible endpoint works, and Azure Foundry too. Claude works through the native Anthropic API. Use a local model (for example Ollama) if your code must not leave your machine. The API keys are stored in the OS credential store (Windows Credential Manager, or the Secret Service on Linux). Each configuration has its own entry. Keys are never written to the repo.

## Tech stack

[Tauri 2](https://tauri.app/) (Rust backend), React, TypeScript, Vite, Tailwind CSS, shadcn/ui, [Shiki](https://shiki.style/), [React Flow](https://reactflow.dev/) with dagre, tree-sitter.

## Build and run

### Prerequisites (all platforms)

- [Node.js](https://nodejs.org/) 20.19 or newer, or 22.12 or newer. The frontend tests need 22.22.2, 24.15 or 26 or newer
- [Rust](https://rustup.rs/) (stable, 2024 edition support)
- `git` on the `PATH` (the app uses it for the cache key and the **Changes** pane)
- Optional: [VS Code](https://code.visualstudio.com/) with the `code` command on the `PATH`, for "Open in editor"

### Windows

1. Install the **Visual Studio Build Tools** with the "Desktop development with C++" workload.
2. Install WebView2. Windows 11 has it already. For Windows 10, get the [Evergreen runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
3. Install Rust with the MSVC toolchain (`rustup default stable-msvc`).
4. Then run:

```powershell
npm install
npm run tauri dev      # development, with hot reload
npm run tauri build    # release build: installer in src-tauri\target\release\bundle\nsis
```

### Linux (Debian / Ubuntu)

```sh
sudo apt install build-essential libwebkit2gtk-4.1-dev libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev libsecret-1-dev gnome-keyring

npm install
npm run tauri dev      # development, with hot reload
npm run tauri build    # release build: .deb and AppImage in src-tauri/target/release/bundle/
```

For other distributions, see the [Tauri prerequisites](https://tauri.app/start/prerequisites/). You need a Secret Service provider (`gnome-keyring` or KWallet). Without one, the app cannot save the API key.

> The first build compiles all Rust dependencies. A cold `tauri build` can take more than 10 minutes.
> Build on the target platform. Cross-building is not supported.

## Use

1. Open **Settings**. Under **LLM configurations**, press **+ New**, enter a name and select the provider: **OpenAI-compatible**, **Azure Foundry** or **Claude**. Enter the values of the provider, then press **Save** or **Test connection**. You can save several configurations, also for the same provider. The provider of a saved configuration cannot change.
   - OpenRouter: `https://openrouter.ai/api/v1`
   - Ollama: `http://localhost:11434/v1` (no key needed)
   - Azure Foundry: only the resource name, for example `my-resource`; the app connects to `https://my-resource.openai.azure.com`. Also enter the deployment name (key required)
   - Claude: no base URL, the app always uses `https://api.anthropic.com/v1`. Select a model or type any model ID, and select the effort, default **high** (key required)

   Under **Model roles**, select the configuration for each role. **Core** does the main work: overviews, modules, LLM flows and analyses. **Helper** does small tasks, such as category names, so a lightweight model is usually enough. The first configuration gets both roles. Until **Core** has a complete configuration, the AI actions stay disabled.
2. Open a repository folder from the start screen or the sidebar, or drop one folder from the file manager on the sidebar. The app lists the detected projects.
3. Recommended: press **Create overview**, select the documentation files, then press **Generate**. When the repo has no documentation, the app infers the overview from its structure. The app writes `brief.md`, `overview.md` and `overview.json` to `<repo>/.ainspector/`. A new run overwrites them. The overview makes the AI answers more precise, and module and project analysis need it. Open the **Overview** pane to read it.
4. Select a project, then press **Identify modules**. Switch between **Modules** and **Graph**; in the graph, hover a module to see the modules it is linked to.
5. Select a module, then select a file to read it.
6. Module analysis: in a module, clear the check of the files you do not want, then run an analysis in the **Analyses** pane (**Analyze N files** opens the pane when it is hidden). When it is done, open **Reports**, then **Agent prompt**, and press **Create**.
7. Project analysis: in **Modules** or **Graph**, check the modules you want (no check means all), then run an analysis in the **Analyses** pane (**Analyze N modules** opens the pane when it is hidden). When it is done, open **Reports**, then **Agent prompt**, and press **Create**.
8. LLM flows: select the **Flows** tab of a project, then press **Identify LLM flows**. Select a flow in the list; select a `file:line` to see the code. Press **Analyze prompts** to review the flow.

The title bar shows the path (`repo › project › module`) of the open repository. Select a name to go to that level. Select the arrow beside a project or module name to switch between siblings; on the current level, the name opens the same list.

## Test

Install the prerequisites of your platform first (see [Build and run](#build-and-run)). The Rust tests compile the full app, so on Linux they need the same system packages. Run all commands from the repository root.

### Rust

The commands are the same on Windows (PowerShell) and Linux:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib            # all unit tests
cargo test --manifest-path src-tauri/Cargo.toml --lib watch::    # only the tests of one module
```

- On Linux, the tray tests start a private D-Bus, so `dbus-daemon` must be in `PATH`.
- Run the `watch::` tests on both platforms. The file watch uses one recursive watch on Windows and one watch per directory on Linux, so a run on one platform does not test the other.
- Two tests use the real OS credential store and are skipped by default. On Linux they need a running, unlocked Secret Service provider. To run them:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored
```

### Frontend

```sh
npm install
npm test            # unit tests (Vitest)
npx tsc --noEmit    # type check
npm run lint        # Oxlint
```

## Known limits

- The prompt budget is fixed at about 100,000 tokens. A very large project gives an error when you identify modules. A module too large for one request cannot be analyzed as a whole: check fewer of its files. In a project analysis, only that module fails. LLM flow identification first drops the importing files, then the prompt files, then gives an error. Batch splitting is not built yet.
- TypeScript path aliases (for example `@/`) look like external packages, so those imports are missing from the import graph.
- A file over 1 MB cannot be read in the app, and a diff over 1 MB is not shown.
- "Open in editor" works only with VS Code. If it is not found, the app shows the file in the file manager.
- The search for LLM calls looks for known SDK names and call patterns. A call that uses an unknown library is not found.
- AI-slop detection is planned. It is not built yet.
- Real code in a `fixtures`, `__fixtures__` or `testdata` folder is treated as a sample and cannot be analyzed, unless the repository has only samples.

## Related Projects

- [Magik Diff](https://github.com/gsscoder/magik-diff) — native git diff viewer with an on-demand LLM explanation pane, for a file, all tracked changes or a past commit.
- [Claude Coding Agents](https://github.com/gsscoder/claude-coding-agents) — specialized subagents and skills for Claude Code.
- [Coding Agent Deployer](https://github.com/gsscoder/coding-agent-deployer) — copies coding agent assets (agents and skills) from git repositories into your projects, and turns them on and off per project.

## License

MIT © [koder0x](https://github.com/gsscoder)
