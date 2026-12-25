// The path of one analysis through the sidebar marks: hidden sidebar, finished run, open pane, open report.
import { mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { makeReport } from "@/test/fixtures";
import { callsOf, deferred, mockCommands } from "@/test/ipc";
import type { Report } from "@/types";

afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe("App sidebar marks", () => {
  it("shows the run and then the new report on the toggle; the pane clears the tab, the report the row", async () => {
    mockWindows("main");
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const answer = deferred<Report>();
    let saved: Report[] = [];
    const calls = mockCommands(
      {
        load_session: () => ({
          openRepos: [{ path: "/repo", projectId: "package.json" }],
          activeRepo: "/repo",
          settingsOpen: false,
          rightSidebar: { open: true, pane: "analyses" },
          tasks: [],
        }),
        save_session: () => null,
        open_repo: () => ({
          root: "/repo",
          name: "repo",
          commit: null,
          docs: [],
          agentContext: [],
          projects: [
            {
              id: "package.json",
              name: "app",
              root: "",
              language: "typescript",
              languages: ["typescript"],
              role: "frontend",
              frameworks: [],
              files: ["a.ts"],
              sample: false,
            },
          ],
        }),
        git_state: () => null,
        watch_repo: () => null,
        unwatch_repo: () => null,
        load_overview: () => ({ kind: "ready", info: { generatedAt: "2026-12-01T00:00:00Z", files: [] } }),
        load_modules: () => ({
          project: "app",
          cacheKey: "k",
          model: "m",
          generatedAt: "2026-12-18T00:00:00Z",
          outdated: false,
          modules: [{ id: "core", name: "core", purpose: "", files: [{ path: "a.ts", primary: true }] }],
        }),
        list_analyses: () => [
          { id: "slop", name: "Slop", category: { id: "design", name: "Design" }, hint: "", description: "" },
        ],
        list_reports: () => ({ reports: saved, changed: [] }),
        start_project_analysis: () => answer.promise,
      },
      { shouldMockEvents: true },
    );
    render(<App />);
    await waitFor(() => expect(callsOf(calls, "watch_repo")).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Run Slop/ })));
    fireEvent.click(screen.getByRole("button", { name: "Sidebar" }));
    const toggle = screen.getByRole("button", { name: "Sidebar, Analyses, running" });
    expect(toggle.getAttribute("title")).toBe("Sidebar, Analyses, running");
    expect(toggle.querySelector(".spinner")).not.toBeNull();

    saved = [makeReport({ id: "r1", projectId: "package.json", createdAt: "2026-12-19T00:00:00Z" })];
    await act(async () => answer.resolve(saved[0]));
    const marked = screen.getByRole("button", { name: "Sidebar, Analyses, new report" });
    expect(marked.querySelector('[data-mark="new"]')).not.toBeNull();

    await act(async () => fireEvent.click(marked));
    const tab = screen.getByRole("tab", { name: "Analyses" });
    expect(tab.querySelector("[data-mark]")).toBeNull();
    // the pane saw the report: the tab stays clear after another pane shows
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: "Tasks" })));
    screen.getByRole("tab", { name: "Analyses" });
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: "Analyses" })));
    const row = () => document.querySelector('[data-focus-id="analysis:slop"]');
    expect(row()?.textContent).toContain("new report");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Reports/ })));
    expect(row()?.textContent).not.toContain("new report");
  });
});
