// Tests of the file metrics across the module views of RepoScreen: one load for all, reloads, and the line jump.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import RepoScreen from "@/components/RepoScreen";
import { CoveredContext, EMPTY_FS, recordChange } from "@/lib/fsChanges";
import type { Workspace } from "@/lib/workspaces";
import { callsOf, mockCommands } from "@/test/ipc";
import type { FileMetrics } from "@/types";

vi.mock("shiki", () => ({
  codeToHtml: async () => '<pre><span class="line">one</span>\n<span class="line">two</span></pre>',
}));

const moduleOf = (id: string) => ({ id, name: id, purpose: "", files: [{ path: `${id}.ts`, primary: true }] });

const metricsOf: FileMetrics = {
  path: "a.ts",
  metrics: { codeLines: 2, longest: { name: "parse", line: 2, value: 1 }, mostComplex: null },
  usedBy: [],
  dependencies: [],
  outliers: [],
};

const workspace: Workspace = {
  repo: {
    root: "/repo",
    name: "repo",
    commit: "c1",
    docs: [],
    projects: [
      {
        id: "package.json",
        name: "app",
        language: "typescript",
        languages: ["typescript"],
        role: "library",
        frameworks: [],
        root: "",
        files: ["a.ts", "b.ts"],
        sample: false,
      },
    ],
  },
  git: null,
  fs: EMPTY_FS,
  overviewState: undefined,
  overviewNoticeDismissed: false,
  projectId: "package.json",
  moduleId: "a",
  modules: {
    "package.json": {
      project: "app",
      cacheKey: "k",
      model: "m",
      generatedAt: "t",
      outdated: false,
      modules: [moduleOf("a"), moduleOf("b")],
    },
  },
  visitedProjects: [],
  visitedModules: [
    { projectId: "package.json", moduleId: "a" },
    { projectId: "package.json", moduleId: "b" },
  ],
  tabs: {},
  files: {},
  flows: {},
  checkedModules: {},
  checkedFiles: {},
  selectedAnalyses: {},
  diffPath: null,
};

function renderScreen() {
  const calls = mockCommands({
    file_metrics: () => [metricsOf],
    list_analyses: () => [],
    list_reports: () => [],
    read_file: () => "one\ntwo",
  });
  Element.prototype.scrollIntoView = vi.fn();
  const view = (shown: Workspace, covered = false) => (
    <CoveredContext.Provider value={covered}>
      <RepoScreen
        workspace={shown}
        onNavigate={() => {}}
        onUiChange={() => {}}
        onModules={() => {}}
      />
    </CoveredContext.Provider>
  );
  const { rerender } = render(view(workspace));
  return {
    loads: () => callsOf(calls, "file_metrics").length,
    show: (change: Partial<Workspace>, covered?: boolean) => rerender(view({ ...workspace, ...change }, covered)),
  };
}

describe("RepoScreen file metrics", () => {
  it("loads once for all module views of a project", async () => {
    const { loads } = renderScreen();
    await screen.findByRole("button", { name: /parse/ });
    expect(loads()).toBe(1);
  });

  it("loads again when a module view shows again and when a project file changes", async () => {
    const { loads, show } = renderScreen();
    await screen.findByRole("button", { name: /parse/ });
    show({ moduleId: "b" });
    await waitFor(() => expect(loads()).toBe(2));
    show({ moduleId: null });
    show({ moduleId: "a" });
    await waitFor(() => expect(loads()).toBe(3));
    show({ fs: recordChange(EMPTY_FS, { root: "/repo", paths: ["a.ts"], all: false, git: false, structural: false }) });
    await waitFor(() => expect(loads()).toBe(4));
  });

  it("waits with the reload while Settings or the diff screen covers the view", async () => {
    const { loads, show } = renderScreen();
    await screen.findByRole("button", { name: /parse/ });
    const fs = recordChange(EMPTY_FS, { root: "/repo", paths: ["a.ts"], all: false, git: false, structural: false });
    show({ fs }, true);
    expect(loads()).toBe(1);
    show({ fs });
    await waitFor(() => expect(loads()).toBe(2));
  });

  it("drops the jump when the commit changes", async () => {
    const { show } = renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /parse/ }));
    const highlighted = () => screen.getAllByText("two").some((row) => row.classList.contains("bg-amber-500/15"));
    await waitFor(() => expect(highlighted()).toBe(true));
    show({ repo: { ...workspace.repo, commit: "c2" } });
    await waitFor(() => expect(screen.getAllByText("two")).toHaveLength(2));
    expect(highlighted()).toBe(false);
  });
});
