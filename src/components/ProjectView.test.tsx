// Tests of ProjectView.tsx: the reload after a file change and the module badges.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useCallback, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import ProjectView from "@/components/ProjectView";
import { CoveredContext, EMPTY_FS, recordChange, type FsChanges } from "@/lib/fsChanges";
import { makeReport } from "@/test/fixtures";
import { isReportUnread, publishReport, requestReport } from "@/lib/reports";
import { callsOf, deferred, mockCommands, type CommandHandler } from "@/test/ipc";
import type { FlowsFile, ModulesFile, Project, ProjectTab } from "@/types";

const project: Project = {
  id: "package.json",
  name: "app",
  root: "apps/web",
  language: "typescript",
  languages: ["typescript"],
  role: "frontend",
  frameworks: [],
  files: ["apps/web/a.ts"],
  sample: false,
};

const modules: ModulesFile = {
  project: "package.json",
  model: "test-model",
  outdated: false,
  generatedAt: "2026-12-18T00:00:00Z",
  durationSecs: 1,
  cacheKey: "k",
  modules: [],
};

const changed = (path: string) =>
  recordChange(EMPTY_FS, { root: "/repo", paths: [path], all: false, git: false, structural: false });

function show(loadModules: CommandHandler) {
  const calls = mockCommands({
    load_modules: loadModules,
    list_analyses: () => [],
    list_reports: () => ({ reports: [], changed: [] }),
  });
  const setData = vi.fn();
  const view = (fs: FsChanges, data: ModulesFile | null) => (
    <ProjectView
      repoRoot="/repo"
      commit={null}
      changes={new Map()}
      repoName="repo"
      project={project}
      active
      onOpenModule={() => {}}
      data={data}
      setData={setData}
      view="modules"
      onViewChange={() => {}}
      flowId={undefined}
      onFlowChange={() => {}}
      checked={new Set()}
      onCheck={() => {}}
      analysisFilter={undefined}
      onClearFilter={() => {}}
      fs={fs}
    />
  );
  const { rerender } = render(view(EMPTY_FS, null));
  return {
    setData,
    count: (cmd: string) => callsOf(calls, cmd).length,
    change: (path: string) => rerender(view(changed(path), modules)),
    identify: () => rerender(view(EMPTY_FS, modules)),
  };
}

describe("ProjectView reload", () => {
  it("loads the modules and reports again when a folder above the project changes", async () => {
    const { count, change } = show(() => modules);
    await waitFor(() => expect(count("list_reports")).toBe(1));
    change("apps");
    await waitFor(() => expect(count("load_modules")).toBe(2));
    await waitFor(() => expect(count("list_reports")).toBe(2));
  });

  it("keeps the modules when a reload fails", async () => {
    let fail = false;
    const { count, change, setData } = show(() => {
      if (fail) throw "half-written file";
      return modules;
    });
    await waitFor(() => expect(setData).toHaveBeenCalledTimes(1));
    fail = true;
    change("apps/web/a.ts");
    await waitFor(() => expect(count("load_modules")).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setData).toHaveBeenCalledTimes(1);
  });

  it("reports no modules when the first load fails", async () => {
    const { setData } = show(() => {
      throw "unreadable file";
    });
    await screen.findByText("unreadable file");
    expect(setData.mock.calls).toEqual([[project.id, null]]);
  });

  it("keeps modules that arrive before the first load fails", async () => {
    const load = deferred<ModulesFile>();
    const { identify, setData } = show(() => load.promise);
    identify();
    await act(async () => load.reject("unreadable file"));
    screen.getByText("unreadable file");
    expect(setData).not.toHaveBeenCalled();
  });
});

const core: ModulesFile = {
  ...modules,
  modules: [{ id: "core", name: "Core", purpose: "", files: [{ path: "apps/web/a.ts", primary: true }] }],
};

const moduleResult = (status: "done" | "nothingFound") => [
  { moduleId: "core", moduleName: "Core", status, text: "", error: null, paths: [] },
];

// Holds the view and the filter as the workspace does.
function Filtered({ repoRoot, filter }: { repoRoot: string; filter: string | undefined }) {
  const [view, setView] = useState<ProjectTab>("modules");
  const [analysisFilter, setFilter] = useState(filter);
  const clearFilter = useCallback(() => setFilter(undefined), []);
  return (
    <ProjectView
      repoRoot={repoRoot}
      commit={null}
      changes={new Map()}
      repoName="repo"
      project={project}
      active
      onOpenModule={() => {}}
      data={core}
      setData={() => {}}
      view={view}
      onViewChange={setView}
      flowId={undefined}
      onFlowChange={() => {}}
      checked={new Set()}
      onCheck={() => {}}
      analysisFilter={analysisFilter}
      onClearFilter={clearFilter}
      fs={EMPTY_FS}
    />
  );
}

const report = (id: string, analysis: string, day: number, status: "done" | "nothingFound") =>
  makeReport({
    id,
    projectId: project.id,
    analysis,
    model: `model-${id}`,
    createdAt: `2026-12-${day}T00:00:00Z`,
    modules: moduleResult(status),
  });

// Newest first, as the backend lists them. The store keeps a list for the whole file, so each test has its own repo.
const bothAnalyses = [report("r2", "slop", 20, "nothingFound"), report("r1", "bugs", 19, "done")];

function showFiltered(repoRoot: string, filter?: string) {
  mockCommands({ load_modules: () => core, list_reports: () => ({ reports: bothAnalyses, changed: [] }) });
  render(<Filtered repoRoot={repoRoot} filter={filter} />);
}

const reportsTab = () => screen.getByRole("button", { name: /^Reports/ });

describe("ProjectView analyses filter", () => {
  it("shows Findings when one analysis found something and a newer one found nothing", async () => {
    showFiltered("/both");
    fireEvent.click(await screen.findByRole("button", { name: "Findings: Core, open report" }));
    // the report that supplied the badge, not the newest one
    screen.getByText("model-r1");
  });

  it("limits the badges and the reports to the filter until it is cleared", async () => {
    showFiltered("/filtered", "slop");
    await screen.findByRole("button", { name: "Nothing found: Core, open report" });
    expect(reportsTab().textContent).toBe("Reports1");
    fireEvent.click(screen.getByRole("button", { name: "Clear filter: slop" }));
    screen.getByRole("button", { name: "Findings: Core, open report" });
    expect(reportsTab().textContent).toBe("Reports2");
    expect(document.activeElement?.textContent).toBe("Modules");
  });

  it("opens a task report that the filter would hide", async () => {
    showFiltered("/task", "slop");
    await screen.findByRole("button", { name: "Nothing found: Core, open report" });
    act(() => requestReport("/task", project.id, { reportId: "r1", tab: "findings" }));
    screen.getByText("model-r1");
    expect(screen.queryByRole("button", { name: /^Clear filter/ })).toBeNull();
  });

  it("keeps the report of a different analysis unread", async () => {
    showFiltered("/unread", "bugs");
    await screen.findByRole("button", { name: "Findings: Core, open report" });
    fireEvent.click(reportsTab());
    screen.getByText("model-r1");
    act(() => publishReport("/unread", { kind: "project" }, report("r3", "slop", 21, "done")));
    screen.getByText("model-r1");
    expect(isReportUnread({ repoRoot: "/unread", projectId: project.id, reportId: "r3" })).toBe(true);
  });

  it("keeps a report unread while Settings or the diff screen covers the view", async () => {
    mockCommands({ load_modules: () => core, list_reports: () => ({ reports: [], changed: [] }) });
    const view = (covered: boolean) => (
      <CoveredContext.Provider value={covered}>
        <Filtered repoRoot="/covered" filter={undefined} />
      </CoveredContext.Provider>
    );
    const { rerender } = render(view(false));
    fireEvent.click(reportsTab());
    await screen.findByText("No reports yet. Run an analysis to create one.");
    const ref = { repoRoot: "/covered", projectId: project.id, reportId: "r1" };

    rerender(view(true));
    await act(async () => publishReport("/covered", { kind: "project" }, report("r1", "bugs", 19, "done")));
    expect(isReportUnread(ref)).toBe(true);

    rerender(view(false));
    expect(isReportUnread(ref)).toBe(false);
  });
});

// Holds the loaded modules and the tab as the workspace does.
function Identifying({ repoRoot, initialView }: { repoRoot: string; initialView: ProjectTab }) {
  const [view, setView] = useState<ProjectTab>(initialView);
  const [data, setData] = useState<ModulesFile | null>(null);
  const keep = useCallback((_projectId: string, next: ModulesFile | null) => setData(next), []);
  return (
    <ProjectView
      repoRoot={repoRoot}
      commit={null}
      changes={new Map()}
      repoName="repo"
      project={project}
      active
      onOpenModule={() => {}}
      data={data}
      setData={keep}
      view={view}
      onViewChange={setView}
      flowId={undefined}
      onFlowChange={() => {}}
      checked={new Set()}
      onCheck={() => {}}
      analysisFilter={undefined}
      onClearFilter={() => {}}
      fs={EMPTY_FS}
    />
  );
}

const flowsFile = (extra: Partial<FlowsFile>): FlowsFile => ({
  project: project.id,
  cacheKey: "k",
  model: "test-model",
  generatedAt: "2026-12-18T00:00:00Z",
  candidates: [],
  unmatched: [],
  flows: [],
  outdated: false,
  ...extra,
});

// A repo root per test: the running tasks are module state.
describe("ProjectView identification", () => {
  async function show(repoRoot: string, initialView: ProjectTab, handlers: Partial<Record<string, CommandHandler>>) {
    mockCommands({
      load_modules: () => null,
      load_flows: () => null,
      list_reports: () => ({ reports: [], changed: [] }),
      ...handlers,
    });
    await act(async () => {
      render(<Identifying repoRoot={repoRoot} initialView={initialView} />);
    });
  }
  const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));

  it("shows the identified modules", async () => {
    await show("/identify-modules", "modules", { generate_modules: () => core });
    await click("Identify modules");
    screen.getByText("Core");
    screen.getByRole("button", { name: "Identify again" });
  });

  it("shows the identified flows", async () => {
    const found = flowsFile({
      flows: [
        {
          id: "f",
          name: "Summarize",
          summary: "",
          uncertain: false,
          locations: [],
          parts: [],
          tags: {
            purpose: "generation",
            model: { name: null, settings: {} },
            outputContract: "free_text",
            inputTrust: "unknown",
            capabilities: [],
            destination: [],
          },
        },
      ],
    });
    await show("/identify-flows", "flows", { generate_flows: () => found });
    await click("Identify LLM flows");
    screen.getByRole("heading", { name: "Summarize" });
  });

  it.each([
    { candidates: [], message: "No LLM calls found. Searched 1 file for LLM SDKs, endpoints and prompt files." },
    { candidates: ["a.py", "b.py"], message: "No LLM flow identified in 2 candidate files." },
  ])("explains an empty result with $candidates.length candidates", async ({ candidates, message }) => {
    // the user must know if the search or the model found nothing
    await show(`/empty-${candidates.length}`, "flows", { load_flows: () => flowsFile({ candidates }) });
    expect(screen.getByText(/^No LLM/).textContent).toBe(message);
    for (const path of candidates) screen.getByText(path);
  });
});
