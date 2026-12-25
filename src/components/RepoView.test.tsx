// Tests of RepoView.tsx: the repos that are open but not active.
import { act, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import RepoView from "@/components/RepoView";
import { EMPTY_FS } from "@/lib/fsChanges";
import { isReportUnread, publishReport } from "@/lib/reports";
import type { Workspace } from "@/lib/workspaces";
import { makeReport } from "@/test/fixtures";
import { mockCommands } from "@/test/ipc";

const workspaceOf = (root: string): Workspace => ({
  repo: {
    root,
    name: root,
    commit: null,
    docs: [],
    agentContext: [],
    projects: [
      {
        id: "app",
        name: "app",
        root: "",
        language: "typescript",
        languages: ["typescript"],
        role: "library",
        frameworks: [],
        files: ["a.ts"],
        sample: false,
      },
    ],
  },
  git: null,
  fs: EMPTY_FS,
  overviewState: undefined,
  overviewNoticeDismissed: false,
  projectId: "app",
  moduleId: null,
  modules: {},
  visitedProjects: ["app"],
  visitedModules: [],
  tabs: { app: "reports" },
  files: {},
  flows: {},
  checkedModules: {},
  checkedFiles: {},
  selectedAnalyses: {},
  diffPath: null,
  contextPath: null,
});

it("keeps a new report of a repo that is not active unread until the repo shows", async () => {
  mockCommands({ load_modules: () => null, list_reports: () => ({ reports: [], changed: [] }) });
  const workspaces = [workspaceOf("/shown"), workspaceOf("/hidden")];
  const view = (activeRoot: string) => (
    <RepoView
      workspaces={workspaces}
      activeRoot={activeRoot}
      onOpen={() => {}}
      onNavigate={() => {}}
      onUiChange={() => {}}
      onModules={() => {}}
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
