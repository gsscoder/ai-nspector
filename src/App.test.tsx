// Tests of the repo watch wiring in App.tsx: the catch-up after the start, the event handling and the failure notice.
import { emit } from "@tauri-apps/api/event";
import { mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { callsOf, deferred, mockCommands, type CommandHandler } from "@/test/ipc";
import type { Repo, RepoChanged } from "@/types";

const repoWith = (files: string[]): Repo => ({
  root: "/repo",
  name: "repo",
  commit: null,
  docs: [],
  projects: [
    {
      id: "package.json",
      name: "app",
      root: "",
      language: "typescript",
      languages: ["typescript"],
      role: "frontend",
      frameworks: [],
      files,
      sample: false,
    },
  ],
});

const event = (change: Partial<RepoChanged>): RepoChanged => ({
  root: "/repo",
  paths: [],
  all: false,
  git: false,
  structural: false,
  ...change,
});

async function startApp(handlers: Partial<Record<string, CommandHandler>> = {}) {
  mockWindows("main");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const calls = mockCommands(
    {
      load_session: () => ({
        openRepos: [{ path: "/repo", projectId: "package.json" }],
        activeRepo: "/repo",
        settingsOpen: false,
        rightSidebar: { open: false, pane: "tasks" },
        tasks: [],
      }),
      open_repo: () => repoWith(["a.ts"]),
      git_state: () => null,
      watch_repo: () => null,
      unwatch_repo: () => null,
      load_overview: () => ({ kind: "missing" }),
      load_modules: () => null,
      list_analyses: () => [],
      list_reports: () => ({ reports: [], changed: [] }),
      ...handlers,
    },
    { shouldMockEvents: true },
  );
  render(<App />);
  await waitFor(() => expect(callsOf(calls, "watch_repo")).toHaveLength(1));
  // lets the startup requests end
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  const count = (cmd: string) => callsOf(calls, cmd).length;
  return { calls, count };
}

// The unlisten calls of the unmount end before the setup file removes the mocks.
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe("App repo watch", () => {
  it("loads the analysis catalog once for all views", async () => {
    const { count } = await startApp();
    expect(count("list_analyses")).toBe(1);
  });

  it("scans and loads the views again after the watch started, as it missed the changes before", async () => {
    const { count } = await startApp();
    expect(count("open_repo")).toBe(2);
    expect(count("load_modules")).toBe(2);
  });

  it("refreshes git and scans again when events were lost", async () => {
    const { count } = await startApp();
    const before = { git: count("git_state"), scan: count("open_repo") };
    await act(() => emit("repo-changed", event({ all: true })));
    expect(count("git_state")).toBe(before.git + 1);
    expect(count("open_repo")).toBe(before.scan + 1);
  });

  it("refreshes git on a structural change without a path", async () => {
    const { count } = await startApp();
    const before = count("git_state");
    await act(() => emit("repo-changed", event({ structural: true })));
    expect(count("git_state")).toBe(before + 1);
  });

  it("keeps the newest scan when an older one answers later", async () => {
    const older = deferred<Repo>();
    const newer = deferred<Repo>();
    let pending = [older, newer];
    let scanned = repoWith(["a.ts"]);
    let queue = false;
    await startApp({ open_repo: () => (queue ? pending.shift()?.promise : scanned) });
    queue = true;
    await act(() => emit("repo-changed", event({ structural: true })));
    await act(() => emit("repo-changed", event({ structural: true })));
    await act(async () => newer.resolve(repoWith(["a.ts", "b.ts", "c.ts"])));
    await act(async () => older.resolve(repoWith(["a.ts", "b.ts"])));
    screen.getByText(/3 files/);
  });

  it("shows a notice when the watch fails", async () => {
    await startApp({
      watch_repo: () => {
        throw "no watches left";
      },
    });
    screen.getByText(/no watches left/);
  });
});

const analysisOf = (id: string) => ({
  id,
  name: id,
  category: { id: "design", name: "Design" },
  hint: "",
  description: "",
});

describe("App analyses pane", () => {
  const modules = () => ({
    project: "app",
    cacheKey: "k",
    model: "m",
    generatedAt: "2026-12-18T00:00:00Z",
    outdated: false,
    modules: [{ id: "core", name: "core", purpose: "", files: [{ path: "a.ts", primary: true }] }],
  });
  const handlers = {
    load_modules: modules,
    list_analyses: () => [analysisOf("slop"), analysisOf("over"), { ...analysisOf("bugs"), category: { id: "defects", name: "Defects" } }],
    save_session: () => null,
  };

  it("keeps a collapsed category over a restart", async () => {
    const { calls } = await startApp({
      ...handlers,
      load_session: () => ({
        openRepos: [{ path: "/repo", projectId: "package.json" }],
        activeRepo: "/repo",
        settingsOpen: false,
        rightSidebar: { open: true, pane: "analyses", collapsedAnalyses: ["design"] },
        tasks: [],
      }),
    });
    const design = screen.getByRole("button", { name: /^Design/, expanded: false });
    expect(screen.queryByText("slop")).toBeNull();
    fireEvent.click(design);
    screen.getByText("slop");
    await waitFor(() => expect(callsOf(calls, "save_session").length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(callsOf(calls, "save_session").slice(-1)[0]?.args).toMatchObject({
        ui: { rightSidebar: { collapsedAnalyses: [] } },
      }),
    );
  });

  it("opens the pane from the header button, which then goes away", async () => {
    await startApp(handlers);
    fireEvent.click(screen.getByRole("button", { name: "Analyze 1 module" }));
    screen.getByRole("heading", { name: "Analyses" });
    expect(screen.queryByRole("button", { name: "Analyze 1 module" })).toBeNull();
  });
});
