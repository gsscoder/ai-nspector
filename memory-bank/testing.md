# ai-nspector testing

- Audience: AI coding agents; machine consumption, not a human audience
- Use: where tests live, how they run, what they must never do; component map in `architecture.md`

## Rules
- No test calls a real LLM or a cloud service

## Backend (`src-tauri/`)
- Run: `cargo test --lib` in `src-tauri/`; all tests are unit tests of the library crate, `tests/` holds only fixtures
- Unit tests inline, a `#[cfg(test)]` module at the end of each source file; parser tests in `src/parse/tests.rs`
- Fixtures: `tests/fixtures/parse/` (per-language sources), `tests/fixtures/scan/` (repo layouts for project detection); found through `env!("CARGO_MANIFEST_DIR")`
- Temporary repos and store folders: `tempfile` (dev dependency)
- `llm.rs`: request and SSE parsing against an in-process HTTP server (`tokio::net::TcpListener` on `127.0.0.1:0`), never a real provider
- Coverage: scan, parse, generated-file detection, module, flow and overview validation, analysis and reports, store and cache, settings, category names, session, window geometry, file access limits, operation registry

## Frontend (`src/`)
- Run: `npm test` (`vitest run`); type check: `npx tsc --noEmit`; `npm run lint` and `npm run build` (`tsc`) also check the test files
- Config: `test` block in `vite.config.ts`, `jsdom` environment, `@` alias shared with the app
- Files: `*.test.ts(x)` next to the code
- Helpers in `src/test/`:
  - `setup.ts` — after each test: Testing Library `cleanup`, `clearMocks()` of `@tauri-apps/api/mocks`, real timers, restored spies and globals
  - `ipc.ts` — `mockCommands(handlers)` mocks the given Tauri commands, records each call and throws on any other command, so an LLM command (`generate_*`, `start_*_analysis`, `create_agent_prompt`, `test_connection`, `name_category`) cannot run; `callsOf`, `deferred`, `queued` for ordered and pending answers
  - `fixtures.ts` — `makeReport`
- Module state: `operations.ts` and `reports.ts` keep state in the module; their tests call `vi.resetModules()` and import the module again per test
- Events: `mockCommands(..., { shouldMockEvents: true })` with `emit` from `@tauri-apps/api/event`
- Time: fake `Date` or fake timers per test; no real waits
- jsdom has no layout and no `ResizeObserver`: stub `ResizeObserver`; code that needs geometry (`useSidebarDrag` drop targets, `restoreFocus`) has no tests
- Coverage: pure logic and stores in `src/lib` (`sidebarOrder`, `operations`, `reports`, `workspaces`) and the `RepoSidebar` row order; screens otherwise rely on `tsc` and ESLint
- A symbol that is not exported is tested through its hook or component