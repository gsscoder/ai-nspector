# Code Probe testing and correctness

- Audience: AI coding agents; machine consumption, not a human audience
- Use: where tests live, how they run, what they must never do, which lints guard correctness; component map in `architecture.md`

## Rules
- No test calls a real LLM or a cloud service

## Backend (`src-tauri/`)
- Run: `cargo test --lib` in `src-tauri/`; all tests are unit tests of the library crate, `tests/` holds only fixtures
- Unit tests inline, a `#[cfg(test)]` module at the end of each source file; parser, scan and settings tests in `src/parse/tests.rs`, `src/scan/tests.rs` and `src/settings/tests.rs`, metric tests of the parser in `src/parse/measure/tests.rs`
- Fixtures: `tests/fixtures/parse/` (per-language sources), `tests/fixtures/scan/` (repo layouts for project detection); found through `env!("CARGO_MANIFEST_DIR")`
- Temporary repos and store folders: `tempfile` (dev dependency)
- `llm.rs`: request and SSE parsing against an in-process HTTP server (`tokio::net::TcpListener` on `127.0.0.1:0`), never a real provider
- Coverage: scan, parse, file metrics, git, file watch, LLM client, generated-file detection, module, flow and overview validation, analysis and reports, store and cache, settings, category names, session, window geometry, tray exit request (consumed once, unanswered one detected), tray host check (Linux), file access limits, operation registry
- Linux only: `tray::tests::tray_host`, compiled out on Windows; a private `dbus-daemon` with a fake `org.kde.StatusNotifierWatcher`, never the session bus; needs `dbus-daemon` in `PATH`
- Linux tests from Windows: run `cargo test --lib` in WSL with `CARGO_TARGET_DIR` on the Linux file system

### Coverage
- Run: `cargo llvm-cov --lib` in `src-tauri/`; `--html` writes `target/llvm-cov/html/`
- One-time setup per machine: `rustup component add llvm-tools`, `cargo install cargo-llvm-cov --locked`
- No coverage threshold, on purpose

### Linting
- Run: `cargo clippy --all-targets` in `src-tauri/`; must give zero findings; `cargo build` and `cargo test` do not run Clippy
- Levels are in `src-tauri/Cargo.toml`, all `deny`:
  - `[lints.rust]`: `warnings`, `unsafe_code`
  - `[lints.clippy]`: `unwrap_used`, `expect_used`, `panic`, `todo`, `unimplemented`, `dbg_macro`, `cast_possible_truncation`, `cast_possible_wrap`, `cast_sign_loss`, `implicit_clone`, `redundant_clone`
- Tests: `src/lib.rs` allows `unwrap_used`, `expect_used` and `panic` under `cfg(test)`
- Fix a cast with `try_from` or `cast_signed()`; do not add `#[allow]` in production code
- `redundant_clone` is in the Clippy `nursery` group and can give false positives; remove it if it makes noise
- Not enabled, on purpose:
  - `needless_pass_by_value`: Tauri commands need owned arguments
  - `format_push_string`: the fix is `let _ = write!(..)`, which hides a `Result` for a negligible gain
  - `indexing_slicing`: mostly safe `serde_json` indexing and tests
  - the whole `pedantic` and `nursery` groups: mostly style, for example `redundant_pub_crate`
- Dylint (custom lints on a nightly toolchain) was tried and not adopted: it needs a nightly toolchain and a second build in its own target folder, it breaks on the long Windows path for one lint, and the lints that fit this repo found nothing

## Frontend (`src/`)
- Run: `npm test` (`vitest run`); type check: `npx tsc --noEmit`; `npm run lint` and `npm run build` (`tsc`) also check the test files
- Lint: `npm run lint` (`oxlint src`, type-aware through `oxlint-tsgolint`); must give zero findings; config in `.oxlintrc.json`, ignores `dist`, `src-tauri`, `src/components/ui/**`
  - On: the `correctness` category, the old ESLint recommended rules outside it, strict TypeScript rules (`no-explicit-any`, `no-non-null-assertion`, `no-empty-object-type`, `consistent-type-assertions` with `never`), `react/rules-of-hooks`, `react/exhaustive-deps`, `typescript/no-floating-promises`, `typescript/switch-exhaustiveness-check`
  - Off on purpose: `react/set-state-in-effect` (the effects reset state on a key change), `react/refs` (false positives, `.current` is read in a callback), `vitest/expect-expect` (the assertions are in helpers), `vitest/require-mock-type-parameters` (style)
  - Not enabled: `typescript/no-misused-promises`; the `suspicious`, `pedantic`, `perf` and `nursery` categories and the `react-perf`, `jsx-a11y`, `unicorn` plugins: mostly style
  - A floating promise gets `void` when the callee handles its own errors
- Coverage: `npm run test:coverage` (`@vitest/coverage-v8`), report in `coverage/`; no threshold, on purpose
- Config: `test` block in `vite.config.ts`, `jsdom` environment, `@` alias shared with the app
- Files: `*.test.ts(x)` next to the code
- Helpers in `src/test/`:
  - `setup.ts` — after each test: Testing Library `cleanup`, `clearMocks()` of `@tauri-apps/api/mocks`, real timers, restored spies and globals
  - `ipc.ts` — `mockCommands(handlers)` mocks the given Tauri commands, records each call and throws on any other command, so an LLM command (`generate_*`, `start_*_analysis`, `create_agent_prompt`, `test_connection`, `name_category`) cannot run; `callsOf`, `deferred`, `queued` for ordered and pending answers
  - `fixtures.ts` — `make*` builders for test data (report, project, repo, workspace, agent file, modules file, change event, session, settings view)
  - `dom.ts` — `stubResizeObserver`, `stubLayout`, `unmountBeforeMocksClear` (views that listen to backend events)
  - `app.tsx` — `startApp`: the whole `App` on a mocked backend, for the `App*.test.tsx` files
- Module state: `operations.ts` and `reports.ts` keep state in the module; their tests call `vi.resetModules()` and import the module again per test
- Events: `mockCommands(..., { shouldMockEvents: true })` with `emit` from `@tauri-apps/api/event`
- Time: fake `Date` or fake timers per test; no real waits, except 20 ms in `startApp` of `src/test/app.tsx` (startup requests end) and in `close` of `App.close.test.tsx` (close listener ends)
- jsdom has no layout and no `ResizeObserver`: call `stubResizeObserver`; code that needs geometry (`useSidebarDrag` drop targets, `restoreFocus`) has no tests, except the folder drop: `RepoSidebar.test.tsx` stubs `document.elementFromPoint`
- Coverage: pure logic and stores in `src/lib`; `App` (repo watch, confirmations, Analyses pane, Settings navigation, back and forward history, sidebar marks in `App.marks.test.tsx`); most components have a test file for selected behavior
- No own test file, among others: `RepoMenu` and `CategoryHeader` (tested through `RepoSidebar`), `TasksPanel`, `RightSidebar`, `StartScreen`, `WindowControls`; hide to tray and the close guard of `App` are in `App.close.test.tsx` (own file, the prompt drafts are module state; its `afterEach` saves them, so the order of the cases is free)
- No automated test, check by hand: tray icon and menu, second start (release build)
- A symbol that is not exported is tested through its hook or component