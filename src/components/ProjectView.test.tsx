// Tests of ProjectView.tsx: the reload after a file change and the module badges.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useCallback, useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import ProjectView from "@/components/ProjectView";
import { CoveredContext, EMPTY_FS, recordChange, type FsChanges } from "@/lib/fsChanges";
import { makeModulesFile, makeProject, makeRepoChanged, makeReport } from "@/test/fixtures";
import { isReportUnread, publishReport, requestReport } from "@/lib/reports";
import { callsOf, deferred, mockCommands, type CommandHandler } from "@/test/ipc";
import type { FlowsFile, ModulesFile, ProjectTab } from "@/types";

const project = makeProject("package.json", { name: "app", root: "apps/web", files: ["apps/web/a.ts"] });

const modules = makeModulesFile({ project: "package.json", model: "test-model", durationSecs: 1 });

const changed = (path: string) => recordChange(EMPTY_FS, makeRepoChanged({ paths: [path] }));

// The props that no test checks; each harness adds the state it holds.
const baseProps: ComponentProps<typeof ProjectView> = {
  repoRoot: "/repo",
  commit: null,
  changes: new Map(),
  repoName: "repo",
  project,
  active: true,
  onOpenModule: () => {},
  data: null,
  setData: () => {},
  flows: undefined,
  setFlows: () => {},
  view: "modules",
  onViewChange: () => {},
  flowId: undefined,
  onFlowChange: () => {},
  checked: new Set(),
  onCheck: () => {},
  fs: EMPTY_FS,
};

function show(loadModules: CommandHandler) {
  const calls = mockCommands({
    load_modules: loadModules,
    list_analyses: () => [],
    list_reports: () => ({ reports: [], changed: [] }),
  });
  const setData = vi.fn();
  const view = (fs: FsChanges, data: ModulesFile | null) => (
    <ProjectView {...baseProps} data={data} setData={setData} fs={fs} />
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

// Holds the view as the workspace does.
function Viewing({ repoRoot }: { repoRoot: string }) {
  const [view, setView] = useState<ProjectTab>("modules");
  return <ProjectView {...baseProps} repoRoot={repoRoot} data={core} view={view} onViewChange={setView} />;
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

function showReports(repoRoot: string) {
  mockCommands({ load_modules: () => core, list_reports: () => ({ reports: bothAnalyses, changed: [] }) });
  render(<Viewing repoRoot={repoRoot} />);
}

const reportsTab = () => screen.getByRole("button", { name: /^Reports/ });

describe("ProjectView reports", () => {
  it("shows Findings when one analysis found something and a newer one found nothing", async () => {
    showReports("/both");
    fireEvent.click(await screen.findByRole("button", { name: "Findings: Core, open report" }));
    // the report that supplied the badge, not the newest one
    screen.getByText("model-r1");
  });

  it("opens the report a task asks for", async () => {
    showReports("/task");
    await screen.findByRole("button", { name: "Findings: Core, open report" });
    act(() => requestReport("/task", project.id, { reportId: "r1", tab: "findings" }));
    screen.getByText("model-r1");
  });

  it("keeps a new report unread while the Reports tab shows another one", async () => {
    showReports("/unread");
    await screen.findByRole("button", { name: "Findings: Core, open report" });
    fireEvent.click(reportsTab());
    screen.getByText("model-r2");
    act(() => publishReport("/unread", { kind: "project" }, report("r3", "slop", 21, "done")));
    screen.getByText("model-r2");
    expect(isReportUnread({ repoRoot: "/unread", projectId: project.id, reportId: "r3" })).toBe(true);
  });

  it("keeps a report unread while Settings or the diff screen covers the view", async () => {
    mockCommands({ load_modules: () => core, list_reports: () => ({ reports: [], changed: [] }) });
    const view = (covered: boolean) => (
      <CoveredContext.Provider value={covered}>
        <Viewing repoRoot="/covered" />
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

// Holds the loaded modules, flows and the tab as the workspace does.
function Identifying({ repoRoot, initialView, fs }: { repoRoot: string; initialView: ProjectTab; fs: FsChanges }) {
  const [view, setView] = useState<ProjectTab>(initialView);
  const [data, setData] = useState<ModulesFile | null>(null);
  const keep = useCallback((_projectId: string, next: ModulesFile | null) => setData(next), []);
  const [flows, setFlows] = useState<FlowsFile | null | undefined>(undefined);
  const keepFlows = useCallback((_projectId: string, next: FlowsFile | null) => setFlows(next), []);
  return (
    <ProjectView
      {...baseProps}
      repoRoot={repoRoot}
      data={data}
      setData={keep}
      flows={flows}
      setFlows={keepFlows}
      view={view}
      onViewChange={setView}
      fs={fs}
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
    const calls = mockCommands({
      load_modules: () => null,
      load_flows: () => null,
      list_reports: () => ({ reports: [], changed: [] }),
      ...handlers,
    });
    const view = (fs: FsChanges) => <Identifying repoRoot={repoRoot} initialView={initialView} fs={fs} />;
    const rendered = await act(async () => render(view(EMPTY_FS)));
    return { calls, change: (path: string) => act(async () => rendered.rerender(view(changed(path)))) };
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

  it("keeps unsaved modules through a reload and says that they are not saved", async () => {
    const unsaved = makeModulesFile({ modules: core.modules, saveError: "disk full" });
    const { calls, change } = await show("/unsaved-modules", "modules", { generate_modules: () => unsaved });
    await click("Identify modules");
    // the cache has no modules, so a reload must not drop the result
    await change("apps/web/a.ts");
    expect(callsOf(calls, "load_modules")).toHaveLength(2);
    screen.getByText("Core");
    screen.getByText("Not saved");
    expect(screen.getByRole("alert").textContent).toContain("disk full");
    await click("Graph");
    expect(callsOf(calls, "module_relations")).toHaveLength(0);
  });

  it("keeps unsaved flows through a reload and says that they are not saved", async () => {
    const unsaved = flowsFile({ candidates: ["a.py"], saveError: "disk full" });
    const { calls, change } = await show("/unsaved-flows", "flows", { generate_flows: () => unsaved });
    await click("Identify LLM flows");
    await change("apps/web/a.ts");
    expect(callsOf(calls, "load_flows")).toHaveLength(1);
    screen.getByText("Not saved");
    expect(screen.getByRole("alert").textContent).toContain("disk full");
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
