// Tests of RepoView.tsx: the repos that are open but not active.
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import RepoView from "@/components/RepoView";
import { isReportUnread, publishReport } from "@/lib/reports";
import { makeModulesFile, makeProject, makeRepo, makeReport, makeWorkspace } from "@/test/fixtures";
import { mockCommands } from "@/test/ipc";

const workspaceOf = (root: string) =>
  makeWorkspace({
    repo: makeRepo({ root, name: root, projects: [makeProject("app", { root: "", role: "library", files: ["a.ts"] })] }),
    git: null,
    projectId: "app",
    visitedProjects: ["app"],
    tabs: { app: "reports" },
  });

it("keeps a new report of a repo that is not active unread until the repo shows", async () => {
  mockCommands({ load_modules: () => null, list_reports: () => ({ reports: [], changed: [] }) });
  const workspaces = [workspaceOf("/shown"), workspaceOf("/hidden")];
  const view = (activeRoot: string) => (
    <RepoView
      onCreateOverview={() => {}}
      workspaces={workspaces}
      activeRoot={activeRoot}
      onOpen={() => {}}
      onNavigate={() => {}}
      onUiChange={() => {}}
      onModules={() => {}}
      onFlows={() => {}}
    />
  );
  const { rerender } = render(view("/shown"));
  expect(await screen.findAllByText("No reports yet. Run an analysis to create one.")).toHaveLength(2);
  const report = makeReport({ id: "r1", projectId: "app" });
  const ref = { repoRoot: "/hidden", projectId: "app", reportId: "r1" };

  await act(async () => publishReport("/hidden", { kind: "project" }, report));
  expect(isReportUnread(ref)).toBe(true);

  rerender(view("/hidden"));
  expect(isReportUnread(ref)).toBe(false);
});

// a navigation activates its repo, so a hidden repo that navigates would take over the screen
it("falls back from a stale module id of a hidden repo only when the repo shows", async () => {
  const modules = makeModulesFile();
  mockCommands({ load_modules: () => modules, list_reports: () => ({ reports: [], changed: [] }) });
  const workspaces = [workspaceOf("/shown"), { ...workspaceOf("/hidden"), moduleId: "gone", modules: { app: modules } }];
  const onNavigate = vi.fn();
  const view = (activeRoot: string) => (
    <RepoView
      onCreateOverview={() => {}}
      workspaces={workspaces}
      activeRoot={activeRoot}
      onOpen={() => {}}
      onNavigate={onNavigate}
      onUiChange={() => {}}
      onModules={() => {}}
      onFlows={() => {}}
    />
  );
  const { rerender } = render(view("/shown"));
  await act(async () => {});
  expect(onNavigate).not.toHaveBeenCalled();

  await act(async () => rerender(view("/hidden")));
  expect(onNavigate).toHaveBeenLastCalledWith("/hidden", "app", undefined);
});
