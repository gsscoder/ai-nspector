# ai-nspector architecture
- Audience: AI coding agents; machine consumption, not a human audience
- Use: fast mental model before work in the repo; concepts in `../.agent-files/intent.md`, tech decisions in `../.agent-files/spec.md`
## Purpose
- Desktop app: help a user understand a repo they did not write, often AI-generated
- Navigation: repo → project → module → file; navigation is the frame, AI analysis is the product
- Implemented: project detection, AI module split with a module graph, repo overview, project analysis (over-engineering, bugs) over selected modules, with agent prompt; module analysis is a project analysis over one module; LLM flows (where the code calls a model and what flows into the call) with a prompt review per flow; AI-slop judgement comes later
- Mission: find improvements in code and turn them into a prompt the user copies into a coding agent (Claude Code, Codex)
## Process model
- Tauri 2, one executable, no sidecar; Windows and Linux
- Rust backend runs all analysis in the app process: walk, parse, LLM calls, cache
- React frontend calls Rust commands through `invoke`; commands are registered in `src-tauri/src/lib.rs`
- Module generation, overview generation, flow identification and analysis emit progress stages as the `modules-progress` event (`{ stage }`); every streamed model call sends its answer text as the `chat-delta` event (`{ text }`)
- `prompt-stats` (`{ files, tokens }`, tokens ≈ chars / 4) is sent before the model call of module generation, overview generation and flow identification, before each module of an analysis and before a flow review
- Analysis emits `project-analysis-progress` (`{ index, total, moduleName }`, 1-based) before each module
## Backend (`src-tauri/src/`)
- `scan.rs` — repo walk (`ignore` crate, respects `.gitignore` but not `.ignore` files, lists hidden files, skips hidden folders, build dirs, `vendor/` only next to a `go.mod`, and `.ainspector/`), project detection from manifests, doc candidates, recent repos; `scan_repo`, `list_recent_repos`
- `parse.rs` + `parse/` (`python.rs`, `csharp.rs`, `script.rs` for TS/JS, `rust.rs`, `go.rs`, `paths.rs`) — tree-sitter imports and top-level symbols per file; syntactic, never runs a language tool chain
  - Reads only regular files (no links, no devices), read capped at `MAX_PARSE_BYTES`; the `go.mod` probe too
  - Go (`tree-sitter-go`): imports are the `import_spec` strings (aliases, blank and dot imports ignored); symbols: functions, methods, struct, interface, other types; an import that starts with the module path of the nearest `go.mod` links to the non-test `.go` files of that folder; external imports give no link; `go::Modules` reads each `go.mod` from disk once per `analyze_project` and builds the folder → files index once; same-package files do not link, `go.work` links, build tags and `replace` lines are not read
- `modules.rs` — module generation: brief + structure prompt, LLM call, validation, cache write; cross-module import counts for the graph; owns the run lock, the cancel flag and the event emitters (`progress`, `delta`, `prompt_stats`), and the helpers shared with flows (`json_object`, `slug`, `claim_unique_id`); `load_modules`, `module_relations`, `generate_modules`, `cancel_generation`
- `flows.rs` — LLM flows: flow types, substring search for candidate files (no AI), numbered-source prompt, LLM call, validation against the sent source, cache; `load_flows`, `generate_flows`; `find_flow` and `numbered_lines` are used by the flow review
- `overview.rs` — repo overview: documented or inferred prompt, 2 LLM calls, validation, atomic write; `load_overview`, `generate_overview`
- `analysis.rs` — analysis of selected modules (a module analysis is one selected module): `ANALYSES` catalog (`over-engineering`, `bugs`), request build, streamed answers, project report, agent prompt; flow review (`FLOW_REVIEW_PROMPT`, not in the catalog); `list_analyses`, `start_project_analysis`, `create_project_agent_prompt`, `start_flow_analysis`, `create_flow_agent_prompt`
- `llm.rs` — LLM client (`reqwest`), two request formats: OpenAI-compatible Chat Completions (`openai`, `azure`), Anthropic Messages (`anthropic`); `complete` (one answer), `stream` (SSE deltas, multi-turn `ChatMessage` list); `test_connection`
- `settings.rs` — provider (`openai`, `azure`, `anthropic`), base URL, model and `Effort` (`low`, `medium`, `high` default, `xhigh`, `max`) in the app data folder; API keys in the OS credential store (`keyring`): entry `llm-api-key` for `openai` and `azure`, `anthropic-api-key` for `anthropic`; `get_settings` (`hasApiKey`, `hasAnthropicApiKey`), `save_settings` (key goes to the entry of `settings.provider`), `remove_api_key(provider)` (deletes that entry only; missing entry is not an error)
- `store.rs` — `<repo>/.ainspector/` paths, `write_store_files` and `read_store_file` (all store I/O; see Storage), provenance record, generic per-project JSON cache read/write (`save_json`, `load_json`; modules and flows), cache key, `git` runner; `open_repo`: `scan_repo`, then `Repo.branch` from `current_branch` (checked-out branch; `None` on a detached HEAD or without git), then recent repos
- `files.rs` — `read_file`: read-only, path must resolve inside the open repo, regular files only, size cap; `open_in_editor`: same path check, starts VS Code (`code.cmd` on Windows, `code` elsewhere) with the path as one argument, no shell
- `error.rs` — shared `AppError`
## Frontend (`src/`)
- `components/` — screens: `StartScreen`, `RepoScreen` (project cards with a role icon), `RepoView`, `ProjectView`, `ModuleView`, `CodeView` (Shiki), `Settings`, `OverviewBar`, `OverviewDialog`, `Notice` (`info`, `warning`, `error` tones), `WindowControls` (minimise, maximise, close of the frameless window; renders nothing while the OS draws the frame, as on Linux); `components/ui/` is shadcn (Base UI)
  - Title bar (`App.tsx`): app version, `Repo.branch` when set, Settings button, `WindowControls`
  - Overview: `OverviewBar` in `RepoScreen` between the nav and the content, at every level; collapsed by default; expanded, it reads `.ainspector/brief.md` and `.ainspector/overview.md` through `read_file` and a `Full | Brief` switch (default Full) shows `overview.md` (inferred source line as a caption) or `brief.md`; Regenerate and Copy buttons; no overview or a failed load → `Create overview` button; `OverviewDialog` opens only from the strip
  - Project: `ProjectView` has the tabs Modules, Graph and Flows, always shown; one action button follows the tab (`Identify modules` or `Identify LLM flows`, `Identify again` when a result exists); the outdated badge shows the data of the active tab; Modules shows module cards, Graph shows `ModuleGraph` (`@xyflow/react`, `dagre` layout; hover dims unrelated modules; edges from `module_relations`); `ProjectAnalysisPanel` (right column: module selection, analysis, run), `ProjectReportView` (report under the modules, held in state only); both only on Modules and Graph, and unmounted on Flows
  - Flows: empty states `No LLM flows identified yet.` (with the action button) and `No LLM calls found. Searched N files ...`; `FlowsView`: left list (name, purpose chip, warning icon for `user_controlled` input, `Uncertain` mark; a toggle lists the candidate files without a flow), right detail (summary, tags, locations with the first marked `interaction point`, parts in order; prompt text as a text node, never HTML; external parts show their source; a part with `verified = false` shows `Text not found verbatim in the source`); each location opens a dialog with `CodeView` at that line and `Open in editor`; `Analyze prompts` runs the flow review, the report (`Prompt review`) shows in `ProjectReportView` under the detail, held in state only, closed when another flow is selected
  - `ProjectReportView` takes `createPrompt(findings)`, so project, module and flow reports each send their own agent prompt call; `CodeView` takes an optional `line` (scrolls to it and highlights it) and shows a warning when the text holds a bidirectional control character (U+202A-U+202E, U+2066-U+2069)
  - Module analysis: `AnalysisPanel` (right column, a Run button per analysis); `ModuleView` has a checkbox per file (all checked by default), `Select all` and `None` buttons; Run with no file checked does not start and shows `Select at least one file to analyze.` in the module error area; `ModuleView` calls `startProjectAnalysis(repoRoot, projectId, analysisId, [module.id], files)` and shows the result in `ProjectReportView` (`requested` = 1, held in state only)
  - `AgentPromptDialog` (opened from `ProjectReportView`: edit, regenerate, copy); `GenerationProgress` (stage, seconds, last run duration, Cancel; `Sent N files, about Nk tokens` from `prompt-stats`; tokens received; with `kind="modules"` the found module names, with `kind="findings"` the count of numbered findings so far); `lib/useGeneration.ts` listens to `modules-progress`, `chat-delta` and `prompt-stats` and holds stage, seconds, streamed text, prompt stats and error of one run
  - LLM not configured: `lib/llmConfigured.ts` context (`useLlmBlocked`) disables every LLM action, `LlmHint` tells why; unknown state keeps actions enabled; configured = model set and (`anthropic`: Anthropic key stored; otherwise base URL set, and for `azure` also a key stored), checked in `App.tsx`
- `api.ts` — typed `invoke` wrappers, progress, project-analysis-progress, chat-delta and prompt-stats listeners, open file in editor (`open_in_editor` command) with a fallback to reveal in folder (`@tauri-apps/plugin-opener`, the only opener permission)
- `settingsApi.ts` — settings wrappers, `removeApiKey(provider)`; API keys are write-only, the backend returns only `hasApiKey` and `hasAnthropicApiKey`
- `types.ts` — mirrors the Rust structs (`Repo`, `Project`, `DocFile`, `ModulesFile`, `OverviewInfo`, `AnalysisInfo`, `ModuleRelation`, `ProjectReport`, `ModuleReport`, `ProjectAnalysisProgress`, `PromptStats`, `FlowsFile`, `Flow`, `FlowTags`, `FlowPart` and the flow enums)
## Flows
```
open_repo         → scan (manifests, no AI) + git branch → Repo { projects, docs, branch }
generate_modules  → scan → parse → brief.md (optional) + structure prompt → LLM → validate (retry once) → .ainspector/modules/
module_relations  → modules cache + parse → cross-module import counts (no AI)
generate_overview → doc texts | structure → LLM: overview.md → validate → LLM: brief.md → .ainspector/
start_project_analysis → per selected module (a module analysis: one, optional file filter): module source + brief.md + structure → LLM stream → ProjectReport (returned, not stored)
create_project_agent_prompt → per module: name + file paths + report text → LLM → prompt text (returned, not stored)
generate_flows    → scan → parse → substring search: candidates + callers + named prompt files (no AI) → none: empty result, no LLM → brief.md (optional) + numbered source → LLM → validate (retry once) → .ainspector/flows/
start_flow_analysis → flow from the flows cache + its files (numbered) + brief.md (optional) → LLM stream → ProjectReport with one entry (returned, not stored)
create_flow_agent_prompt → flow name + file paths + report text → LLM → prompt text (returned, not stored)
```
### Open repo
- Deterministic: a file belongs to the nearest manifest above it; files under no manifest form the `(other files)` project
- Each project gets a `Role` (`backend`, `frontend`, `desktop`, `fullstack`, `library`, `cli`, `fixture`, `test`, `unknown`) from the folder name and manifest content; checked in this order: `fixture` (folder `fixtures`, `testdata`, `examples`, `samples`), `test` (folder `test`, `tests`, `e2e`, or a `.tests`/`-test`/`_tests`-style suffix, or a .NET test marker in a `.csproj`), `library` (`.csproj` with `<OutputType>Library`), then the known frameworks of the manifest: `desktop`, `fullstack` (or frontend plus backend), `frontend`, `backend`, `cli`
- Go: `go.mod` is the manifest, `go.work` is not; name = last segment of the `module` path without a `/vN` suffix (single-line, block form, quoted path, trailing comments handled); `require` lines (indirect skipped, `/vN` stripped) feed framework detection (Gin, Echo, Fiber, Chi, gRPC, Cobra, urfave/cli, Wails, Fyne); the manifest gives no `Library` or `test` role (a `testdata` folder gives Fixture as before)
- Second walk collects doc candidates (`Repo.docs`), some marked suggested; also enters `.github/`, `.agent-files/`, `.cursor/`
- Adds the repo to recent repos
### Module generation
- Input: `brief.md` first when it exists and is not blank (`<<<BRIEF>>>` block, used only to name and group modules), then structure, one line per file: path, project-internal imports, top-level symbols; no source text
- Over `MAX_PROMPT_TOKENS`: drop symbols; still too large → error; the brief is never dropped and counts in both tries
- Output: JSON; unparsable or no modules → retry once, then error
- Validation repairs the answer: unknown paths dropped, exactly one primary module per file (first claim wins), files left out go to an `Unassigned` module
- `load_modules` reads the cache and computes `outdated`; no automatic LLM call, the user regenerates
- The saved `ModulesFile` holds `durationSecs` (seconds from the start of the run to the save; absent in older files)
- `module_relations`: counts file imports between primary modules (`from`, `to`, `count`), sorted; imports inside one module or with a file without a module are skipped; no cache → empty list
### Repo overview
- One per repo, not per project
- Documented mode: text of the user-selected doc files; only paths from `Repo.docs` are accepted
- Inferred mode (`infer = true`, empty `files`): project list, file paths or folder counts, manifest text, module names and purposes from existing caches; no source text
- Call 1 writes `overview.md` with fixed headings; missing headings or no facts (`Not documented`, with or without a period) → retry once; documented mode only: `INSUFFICIENT_SOURCES` sentinel → error, no retry
- Call 2 writes `brief.md` from the overview only
- Inferred result: the code, not the model, writes a source line at the top of `overview.md`
- Before the write, one line-end period is removed from each line of `overview.md` and `brief.md` outside code fences (an ellipsis stays); the prompts also forbid it
- Write: temp files, then rename (`overview.md`, `brief.md`, `overview.json`); on error or cancel the old files stay
- Exists only when the three files exist; `overview.json` holds `generatedAt` (RFC 3339), the doc files of a documented run (empty when inferred) and `durationSecs` (optional); no cache key, no outdated state
- UI: `OverviewBar` shows the stored texts; `OverviewDialog` picks the doc files and runs the generation
### Analysis
- One command, `start_project_analysis`: one analysis over the modules the user selects, one request per module, one after the other; a module analysis is the same call with one module id; no chat, no follow-up, no stored state
- Two analyses, both review only: `over-engineering`, `bugs` (defects with a concrete failure scenario: functional, security, data, integration, performance, concurrency, compatibility, UI/UX)
- Needs `brief.md`: missing → error before any request; an unknown module id or an unreadable module file → error before any request; no modules cache → error
- Module and its file list come from the modules cache by `project_id` + `module_id`, never from the frontend; every module file must be a project file of the scan, else `Not a file of this project: <path>` before any request
- Optional `files` (repo-relative paths): a filter over the module files from the cache, valid only with one module id; omitted → all module files; checked before any request: empty list → error `Select at least one file to analyze.`, a path not in the module → error `File not in module: <path>`, `files` with other than one module id → error `A file selection needs exactly one module.`; secondary-only selections are allowed
- Request per module: system prompt (analysis prompt + project rules), then one context message: `<<<BRIEF>>>` (`brief.md`), `<<<STRUCTURE>>>` (project structure), selected module files sorted by path, each in a `<<<FILE path>>>` block, and the line `analyze this module: <name>`; secondary files are marked `| secondary` and are context only, no findings on them; a file imported from outside the module gets `| imported by: <paths>`, sorted, at most 5, then `+N more`, derived from the structure; a deselected file is still part of the module, so it never shows as an importer from outside; with a partial selection the line `module files not shown: <paths>` comes before `analyze this module`, and a project rule tells the model these files belong to the module and that it reports no finding that depends on their content
- Over `MAX_PROMPT_TOKENS` (system + context, tokens ≈ chars / 4): drop symbols; still too large → error `The module is too large for one request`; that module fails alone, the run goes on; an LLM error fails that module only
- Answer is free text streamed over `chat-delta`; `prompt-stats` and `project-analysis-progress` precede each module call
- Result `ProjectReport` (analysis id, model, `createdAt`, `cancelled`, `durationSecs`, modules): each `ModuleReport` is `done`, `nothingFound` (trimmed answer is exactly `No over-engineering found.` or `No defects found.`) or `failed` (with error, empty text); `durationSecs` is the seconds from the start of the run to the end
- Cancel: the module in flight is dropped; the report has `cancelled = true` and the modules finished before
- Not stored: the UI holds the report until closed or a new run
- `create_project_agent_prompt`: the frontend sends `{ moduleId, text }` per `done` module; file paths come from the modules cache; each module is one section (name, file paths, findings), all module files even after a file filter, no source text; no findings → error; one non-streamed call; the prompt presents the findings as proposals with their confidence, tells the coding agent to verify each one in the code first (and to write a failing test first when the repo has tests), and asks it to report applied and skipped findings with the reason; the answer loses one code fence (`overview::unfence`); empty answer → error; not stored, the UI holds it
### LLM flows
- A flow: one place where the code calls a model (interaction point) plus what flows into the call: system instructions, templates, injected variables, tool definitions, output schema; a port of the core of the Prompt Spec skill, without its stable ids and its chat
- Discovery, no AI: a project file is a candidate when its text holds an SDK or package name (`SDK_NAMES`, case-insensitive) or a call, endpoint or CLI marker (`CALL_MARKERS`, case-sensitive); hit lines are recorded; unreadable, too large or non-UTF-8 files are skipped; substring heuristic, a missed call means a new pattern
  - Context files: callers (project files that import a candidate, one level, from `parse`), and prompt files (`.prompt`, `.jinja`, `.j2`, `.hbs`, or `.md`, `.txt`, `.yaml`, `.yml` under a `prompts` or `templates` folder; walk of the project folder, same rules as the repo walk) kept only when a candidate or a caller names their file name; a candidate line that names a kept prompt file is a hit too
  - No candidate: an empty result is stored, no LLM call
- Input: `brief.md` when present, then the candidates, then the context files, sorted by path, each as `<<<FILE path | hits: ...>>>` or `<<<FILE path | context>>>` with every line as `n| text`
- Over `MAX_PROMPT_TOKENS`: drop the callers, then the prompt files; still too large → error; the brief is never dropped
- Output: JSON, per flow: name, summary, uncertain, locations (`path:line`, first = interaction point), tags (purpose, model name and settings, output contract, input trust and note, capabilities with `sideEffecting`, destination), parts in assembly order (kind, label, text, location, external source); text loaded at runtime has `text: null` and `external { type, ref }`, never guessed
- Validation: unparsable JSON or an unknown enum value → retry once, then error; an empty list is valid; a location must name a sent file and a line inside it, else it is dropped; a flow with no valid location is dropped; a flow whose first location was dropped, or with a part that has neither text nor external source, becomes `uncertain`; non-scalar settings dropped; part text checked against the source after normalization (`\n`, `\r`, `\t` escapes and whitespace runs become one space): not found → `verified = false` on that part only; id = unique slug of the name; flows sorted by first location (path, then line); `unmatched` = candidates in no flow location
- Saved `FlowsFile`: project, cache key, model, `generatedAt`, candidates, unmatched, flows, `durationSecs`; `load_flows` computes `outdated` like modules; flows need no modules
- Flow review: `start_flow_analysis`, one flow at a time; the flow and its files (unique paths of the flow and part locations, sorted, numbered lines) come from the flows cache, never from the frontend; every flow file must be a project file or a prompt file, else `Not a file of this project: <path>`; the flow goes as JSON in a `<<<FLOW>>>` block; brief optional; no flows cache, unknown flow id, unreadable file or over budget → error before any request; reviews prompt correctness (contradictions, output format against the code that reads the answer, placeholders, settings) and prompt design; `No prompt issues found.` → `nothingFound`; result is a `ProjectReport` (analysis `prompt-review`) with one entry, the flow in place of a module; cancel → `cancelled = true` and no entry
- `create_flow_agent_prompt`: flow name, its file paths and the findings, never source text; empty findings → error; same agent prompt call as modules
## Storage
- `<repo>/.ainspector/` — repo data: `modules/<project-slug>-<hash>.json` (one per project), `flows/<project-slug>-<hash>.json` (one per project, same name rule), `overview.md`, `brief.md`, `overview.json`
  - On first create writes `.ainspector/.gitignore` with `*`; the repo's own `.gitignore` is never edited
  - Paths inside are relative to the repo root; no secrets
  - The repo controls this folder: store folders must be real folders (canonical path = canonical repo + relative path), reads take only regular files up to `MAX_STORE_BYTES`, writes go to a `create_new` temp file and a rename (a link is replaced, never followed)
  - Provenance: a store file counts only when the app wrote it; `store-record.json` in the app data folder maps canonical repo path → store file → FNV-1a of the written text; no record or another hash → absent (no brief, no cache, no overview); a damaged record counts as empty
- App data folder — `settings.json` (provider, base URL, model, effort; missing `effort` loads as `high`), `recent_repos.json`, `store-record.json` (provenance of `.ainspector` files)
- OS credential store — API keys: `llm-api-key` (`openai`, `azure`), `anthropic-api-key` (`anthropic`); never written to a file or sent to the frontend
- Cache key (`store::cache_key`): `git:<HEAD>`; uncommitted or untracked project changes → `git:<HEAD>+fp:<hash>`; no git, or a repo-local filter driver (`filter.*.clean|smudge|process` in local or worktree config, includes too; a clean filter would run on the worktree compare) → `fp:<hash of paths, sizes, mtimes>`
- Stored key differs from the current key → modules or flows shown with an outdated badge until regenerated; the flows key covers the project files, not the prompt files outside them
## LLM and privacy
- One client for cloud or local OpenAI-compatible servers and for the native Anthropic API; settings: provider, base URL, model, effort, optional API key
  - `azure` (Azure Foundry): base URL reduced to scheme, host and port, then `/openai/v1/chat/completions`; key in the `api-key` header; API key required
  - `anthropic` (Claude): base fixed to `https://api.anthropic.com/v1`, stored base URL ignored; `POST {base}/messages`, headers `x-api-key` and `anthropic-version: 2026-10-21`; top-level `system`; `max_tokens` 64000 (stream) / 16000 (complete); `output_config.effort` always sent; no `thinking` param (adaptive by default); JSON mode ignored, JSON comes from the prompt plus validate and retry once; stream: `content_block_delta` `text_delta` → text, `message_stop` ends, `message_delta` `stop_reason` `max_tokens` → cut-off error, `refusal` → refusal error, `error` event → error; API key required
  - Settings tab "Claude": no base URL field; model is free text with suggestions (`claude-sonnet-5-5` default, `claude-opus-5-5`, `claude-haiku-5-5`, `claude-fable-5-2`); effort select, default `high`; "Remove key" removes the key of the visible tab
- Module and overview generation send structure, `brief.md` or doc text only; analysis sends per selected module (a module analysis: one) the source of the module files (with `files`: the selected files only), `brief.md` and the structure to the configured LLM; source leaves the machine only if the base URL points to a cloud LLM or the provider is `anthropic`; no consent dialog, the base URL is the user's choice
- Flow identification sends the source of the candidate, caller and prompt files, and `brief.md`; the flow review sends the flow, the source of its files and `brief.md`
- The agent prompt input holds module or flow names, file paths and findings, never source text
- Doc text, structure input, the overview, the brief, module source, flow source, the flow JSON and the findings are untrusted: prompts wrap them in `<<<...>>>` delimiters and mark them as data, not instructions; `overview::neutralize_body` (every `<<<` becomes `<< <`, lines kept) and `neutralize_field` (also `>>>` and line breaks) make sure untrusted text cannot close a block; flows `normalize` applies the same, so part checks agree
- The agent prompt tells the coding agent to single-quote file paths in shell commands
- LLM requests follow no redirect; saving a new OpenAI/Azure base URL origin without a new key deletes the stored `llm-api-key`
- `git` runs with `core.fsmonitor=false`, `safe.bareRepository=explicit` and no optional locks, the diff with `--no-ext-diff --no-textconv`, since the repo may be untrusted
- Webview: strict CSP in `tauri.conf.json` (`default-src 'none'`, `script-src 'self' 'wasm-unsafe-eval'` for Shiki, `style-src-attr 'unsafe-inline'` for Shiki HTML, IPC only in `connect-src`); opener permission only `allow-reveal-item-in-dir`
## Invariants
- One generation at a time: `RunGuard` in `modules.rs`, shared by `generate_modules`, `generate_overview`, `generate_flows`, `start_project_analysis`, `create_project_agent_prompt`, `start_flow_analysis` and `create_flow_agent_prompt`; one `CANCEL` flag, set by `cancel_generation`
- Every project file has exactly one primary module
- File access is read-only and limited to the open repo
- One repo open at a time
## Later (not MVP)
- More analyses (AI-slop, security as its own analysis) and categories in the analysis panel
- Stored project reports
- Batch split for large projects, large modules and large flow inputs; deterministic clustering before the LLM; deterministic pre-signals in the analysis prompt
- Markdown rendering of reports; consent dialog for cloud LLMs
- SQLite if analysis findings need queries; macOS build
