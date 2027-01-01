// The path of one analysis through the sidebar marks: hidden sidebar, finished run, open pane, open report.
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { onRepo, startApp } from "@/test/app";
import { unmountBeforeMocksClear } from "@/test/dom";
import { makeModulesFile, makeReport, makeSession } from "@/test/fixtures";
import { deferred } from "@/test/ipc";
import type { Report } from "@/types";

unmountBeforeMocksClear();

describe("App sidebar marks", () => {
  it("puts a dot on Tasks when an overview starts; the Tasks pane clears it for the rest of the run", async () => {
    const run = deferred<unknown>();
    await startApp({
      load_session: () => makeSession({ ...onRepo, rightSidebar: { open: true, pane: "overview" } }),
      save_session: () => null,
      generate_overview: () => run.promise,
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create overview" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Generate" })));
    const marked = screen.getByRole("tab", { name: "Tasks, new task" });
    expect(marked.querySelector('[data-mark="new"]')).not.toBeNull();

    await act(async () => fireEvent.click(marked));
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: /^Overview/ })));
    expect(screen.getByRole("tab", { name: "Tasks" }).querySelector("[data-mark]")).toBeNull();
    // the tasks are module state: a run that does not end would mark the next test
    await act(async () => run.reject("Cancelled"));
  });

  it("shows the run and then the new report on the toggle; the pane clears the tab, the report the row", async () => {
    const answer = deferred<Report>();
    let saved: Report[] = [];
    await startApp({
      load_session: () => makeSession({ ...onRepo, rightSidebar: { open: true, pane: "analyses" } }),
      save_session: () => null,
      load_overview: () => ({ kind: "ready", info: { generatedAt: "2026-12-01T00:00:00Z", files: [] } }),
      load_modules: () =>
        makeModulesFile({ modules: [{ id: "core", name: "core", purpose: "", files: [{ path: "a.ts", primary: true }] }] }),
      list_analyses: () => [
        { id: "slop", name: "Slop", category: { id: "design", name: "Design" }, hint: "", description: "" },
      ],
      list_reports: () => ({ reports: saved, changed: [] }),
      start_project_analysis: () => answer.promise,
    });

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
