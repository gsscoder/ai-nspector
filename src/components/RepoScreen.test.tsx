// Tests of RepoScreen: the file metrics across the module views (one load for all, reloads, the line jump), and the
// agent context card and screen.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import RepoScreen from "@/components/RepoScreen";
import { CoveredContext, EMPTY_FS, recordChange } from "@/lib/fsChanges";
import type { Workspace } from "@/lib/workspaces";
import { callsOf, mockCommands } from "@/test/ipc";
import type { AgentFile, FileMetrics } from "@/types";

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
    agentContext: [],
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
  contextPath: null,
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

const agentFile = (path: string, group: AgentFile["group"]): AgentFile => ({
  path,
  source: path,
  group,
  size: 400,
  atStart: false,
  local: false,
});

describe("RepoScreen agent context", () => {
  const repo = {
    ...workspace.repo,
    agentContext: [agentFile("AGENTS.md", "instructions"), agentFile("docs/a.md", "knowledge"), agentFile("docs/b.md", "knowledge")],
  };
  const home: Workspace = { ...workspace, repo, projectId: null, moduleId: null, visitedModules: [] };

  function renderContext(first: Workspace) {
    mockCommands({ file_metrics: () => [metricsOf], list_analyses: () => [], read_file: () => "one\ntwo" });
    // jsdom has no layout: an element takes space unless a hidden parent holds it
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
      return Object.assign(this.closest("[hidden]") ? [] : [new DOMRect()], { item: () => null });
    });
    const onUiChange = vi.fn();
    const view = (shown: Workspace) => (
      <RepoScreen workspace={shown} onNavigate={() => {}} onUiChange={onUiChange} onModules={() => {}} />
    );
    const { rerender } = render(view(first));
    return { onUiChange, show: (next: Workspace) => rerender(view(next)) };
  }

  const title = () => screen.getByRole("heading", { name: "Agent context", level: 2 });

  it("opens the screen from a subcard, between the projects and the samples", () => {
    const sample = { ...workspace.repo.projects[0], id: "s", sample: true };
    const { onUiChange } = renderContext({ ...home, repo: { ...repo, projects: [...repo.projects, sample] } });
    const names = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    const at = (text: string) => names.findIndex((name) => name.includes(text));
    expect(at("library (root)")).toBeLessThan(at("Knowledge"));
    expect(at("Knowledge")).toBeLessThan(at("Samples and test data"));
    fireEvent.click(screen.getByRole("button", { name: /^Knowledge/ }));
    expect(onUiChange).toHaveBeenCalledExactlyOnceWith({ kind: "context", path: "docs/a.md" });
  });

  it("shows the card in a repo without projects", () => {
    renderContext({ ...home, repo: { ...repo, projects: [] } });
    screen.getByText("No projects found in /repo.");
    screen.getByRole("button", { name: /^Knowledge/ });
  });

  it("focuses the title on open and the subcard of the selected file on return", async () => {
    const { show } = renderContext(home);
    show({ ...home, contextPath: "AGENTS.md" });
    expect(document.activeElement).toBe(title());
    show({ ...home, contextPath: "docs/b.md" });
    await screen.findByText("two");
    show(home);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Knowledge/ }));
  });

  it("shows the first file while the selected one is gone, and the selected one again when it is back", async () => {
    const selected = { ...home, contextPath: "docs/b.md" };
    const { show } = renderContext(selected);
    const current = () => screen.getAllByRole("button", { current: true }).map((b) => b.title);
    const [before] = current();
    show({ ...selected, repo: { ...repo, agentContext: repo.agentContext.filter((f) => f.path !== "docs/b.md") } });
    expect(current()).not.toEqual([before]);
    expect(current()).toHaveLength(1);
    show(selected);
    expect(current()).toEqual([before]);
  });

  it("does not take the focus when the session restores the screen", async () => {
    renderContext({ ...home, contextPath: "docs/b.md" });
    await screen.findByText("two");
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the visited module views mounted while the screen shows", async () => {
    const visited = { ...home, visitedModules: workspace.visitedModules };
    const { show } = renderContext({ ...visited, projectId: "package.json", moduleId: "a" });
    const reports = screen.getAllByRole("button", { name: /^Reports/ })[0];
    fireEvent.click(reports);
    show({ ...visited, contextPath: "AGENTS.md" });
    await screen.findByText("Files that direct AI coding agents in this repo", { exact: false });
    expect(reports.isConnected).toBe(true);
    expect(reports.closest("[hidden]")).not.toBeNull();
    show({ ...visited, projectId: "package.json", moduleId: "a" });
    expect(reports.getAttribute("aria-pressed")).toBe("true");
  });
});
