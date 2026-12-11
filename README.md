# AI-nspector

![version](https://img.shields.io/badge/version-0.12.14-blue)

An AI-powered code inspector for desktop. Use it on your own repository or to explore a new one. More and more code is AI-generated, and this app helps you see what is in it and what to improve.

Open a repository. The app finds its projects, asks an LLM to split a project into logical modules, and lets you read the files of each module. Then it reviews a module, or a selection of modules, for over-engineering or bugs, and turns the findings into a prompt that you copy into a coding agent (Claude Code, Codex). It also finds the LLM flows of a project, the places where the code calls a model, and reviews their prompts.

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

### Analyses

| Analysis | Finds |
|----------|-------|
| **Over-engineering** | Code that can do the same thing more directly: dead code, needless abstraction, pass-throughs, speculative flexibility. |
| **Bugs** | Defects with a concrete failure scenario: security, data, integration, concurrency, performance and more. |

- **Module analysis** runs one analysis on one module.
- **Project analysis** runs one analysis on the modules you select, one module after the other.
- Both need the repo overview. The report shows each module as done, nothing found or failed. It is not saved.
- **Create agent prompt** turns a report into a prompt for a coding agent. The prompt lists the findings as proposals with their confidence and tells the agent to verify each one in the code before it changes anything. Edit it if needed, then copy it.

Both analyses review only. The app never changes your code.

### LLM flows

An LLM flow is one place where the code calls a model, plus all that goes into the call: system instructions, prompt templates, injected variables, tool definitions and the output schema.

- **Identify LLM flows** first searches the project files for LLM SDKs, endpoints and prompt files. No AI. Only the files it finds, the files that import them and the prompt files they name go to the LLM.
- For each flow, the app shows a summary, the tags (purpose, model and settings, output contract, input trust, tools, destination) and the prompt parts with their `file:line`. Prompt text that the code loads at runtime (database, config, prompt registry) is shown as an external source. It is never guessed.
- Each prompt text is checked against the source. A flow that rests on a guess is marked **uncertain**.
- **Analyze prompts** reviews the selected flow for prompt correctness (contradictions, output format against the code that reads the answer, placeholders, settings) and prompt design. Then press **Create agent prompt**. The report is not saved.
- Flows do not need modules.

### Privacy

- **Module identification** sends structure only (file paths, imports, symbols) and the repo brief. No source code.
- **Repo overview** sends the text of the documentation files that you select. Do not select files that hold secrets or internal URLs. When a repo has no documentation, you can confirm an overview inferred from the structure: file paths, manifest files and module names. No source code is sent.
- **Module and project analysis send the source code of the module files**, the project structure and the repo brief.
- **LLM flow identification sends the source code of the files that the search finds**, the files that import them, the prompt files they name, and the repo brief.
- **Flow analysis sends the selected flow and the source code of its files**, and the repo brief.

Any OpenAI-compatible endpoint works, and Azure Foundry too. Claude works through the native Anthropic API. Use a local model (for example Ollama) if your code must not leave your machine. The API keys are stored in the OS credential store (Windows Credential Manager, or the Secret Service on Linux). Each provider has its own entry. Keys are never written to the repo.

## Tech stack

[Tauri 2](https://tauri.app/) (Rust backend), React, TypeScript, Vite, Tailwind CSS, shadcn/ui, [Shiki](https://shiki.style/), [React Flow](https://reactflow.dev/) with dagre, tree-sitter.

## Build and run

### Prerequisites (all platforms)

- [Node.js](https://nodejs.org/) 20 or newer
- [Rust](https://rustup.rs/) (stable, 2024 edition support)
- `git` on the `PATH` (the app uses it for the cache key)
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

1. Open **Settings**. Select **OpenAI-compatible**, **Azure Foundry** or **Claude**. For **OpenAI-compatible**, enter the base URL, the model and the API key. For **Azure Foundry**, enter the resource name, the deployment name and the API key. For **Claude**, select a model or type any model ID, select the effort (default **high**) and enter the API key. Press **Save** or **Test connection**. Each provider keeps its own saved configuration. To switch, select its tab and press **Save**; you do not type the values again. A dot marks the active provider. **Remove configuration** deletes the saved values and the key of the visible tab. Until the active provider is configured, the AI actions stay disabled.
   - OpenRouter: `https://openrouter.ai/api/v1`
   - Ollama: `http://localhost:11434/v1` (no key needed)
   - Azure Foundry: only the resource name, for example `my-resource`; the app connects to `https://my-resource.openai.azure.com` (key required)
   - Claude: no base URL, the app always uses `https://api.anthropic.com/v1` (key required)
2. Open a repository folder. The app lists the detected projects.
3. Recommended: press **Overview**, select the documentation files (or **Infer from structure** when there are none), then press **Generate**. The app writes `brief.md`, `overview.md` and `overview.json` to `<repo>/.ainspector/`. A new run overwrites them. The overview makes the AI answers more precise, and project analysis needs it.
4. Select a project, then press **Identify modules**. You can cancel while it runs. Switch between **Modules** and **Graph**; in the graph, hover a module to see the modules it is linked to.
5. Select a module, then select a file to read it.
6. Module analysis: in the **Analyses** panel of a module, press **Run** on an analysis. When the report is ready, press **Create agent prompt**.
7. Project analysis: in the **Project analysis** panel of a project, select an analysis and the modules, then press **Run**. When the report is ready, press **Create agent prompt**.
8. LLM flows: select the **Flows** tab of a project, then press **Identify LLM flows**. Select a flow in the sidebar; select a `file:line` to see the code. Press **Analyze prompts** to review the flow.

The breadcrumb at the top (`repo › project › module`) has a dropdown on each level to switch between siblings.

## Test

```sh
cd src-tauri && cargo test --lib    # Rust unit tests
npx tsc --noEmit                    # type check the frontend
```

## Known limits

- The prompt budget is fixed at about 100,000 tokens. A very large project gives an error when you identify modules. A module too large for one request cannot be analyzed; in a project analysis, only that module fails. LLM flow identification first drops the importing files, then the prompt files, then gives an error. Batch splitting is not built yet.
- TypeScript path aliases (for example `@/`) look like external packages, so those imports are missing from the import graph.
- "Open in editor" works only with VS Code. If it is not found, the app shows the file in the file manager.
- Reports are not saved: closing a report loses it.
- The search for LLM calls looks for known SDK names and call patterns. A call that uses an unknown library is not found.
- AI-slop detection is planned. It is not built yet.

## Related Projects

- [Magik Diff](https://github.com/gsscoder/magik-diff) — native git diff viewer with an on-demand LLM explanation pane, for a file, all tracked changes or a past commit.
- [Claude Coding Agents](https://github.com/gsscoder/claude-coding-agents) — specialized subagents and skills for Claude Code.
- [Coding Agent Deployer](https://github.com/gsscoder/coding-agent-deployer) — copies coding agent assets (agents and skills) from git repositories into your projects, and turns them on and off per project.

## License

MIT © [koder0x](https://github.com/gsscoder)
