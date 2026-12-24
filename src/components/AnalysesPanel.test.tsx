// Tests of the Analyses pane: categories and their collapse, the scope line and the cancel of a run.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import AnalysesPanel from "@/components/AnalysesPanel";
import { EMPTY_FS } from "@/lib/fsChanges";
import type { Workspace } from "@/lib/workspaces";
import { makeReport } from "@/test/fixtures";
import { callsOf, deferred, mockCommands } from "@/test/ipc";
import type { AnalysisInfo, Module, OverviewInfo, Report } from "@/types";

const analysisOf = (id: string, name: string, category: string): AnalysisInfo => ({
  id,
  name,
  category: { id: category, name: category.toUpperCase() },
  hint: "needless code",
  description: `${name} description`,
});

const bugs = analysisOf("bugs", "Bugs", "defects");
const slop = analysisOf("slop", "Slop", "design");
const over = analysisOf("over", "Over", "design");

const moduleOf = (id: string): Module => ({
  id,
  name: id,
  purpose: "",
  files: [
    { path: `${id}/a.ts`, primary: true },
    { path: `${id}/b.ts`, primary: true },
  ],
});

// Reports and tasks live outside the views, so each test opens its own repo.
let repoCount = 0;

function workspaceOf(change: Partial<Workspace>): Workspace {
  const root = `/repo${repoCount++}`;
  return {
    repo: {
      root,
      name: "repo",
      commit: null,
      docs: [],
      projects: [
        {
          id: "p",
          name: "app",
          root: "",
          language: "typescript",
          languages: ["typescript"],
          role: "library",
          frameworks: [],
          files: [],
          sample: false,
        },
      ],
    },
    git: null,
    fs: EMPTY_FS,
    overviewState: undefined,
    overviewNoticeDismissed: false,
    projectId: "p",
    moduleId: null,
    modules: {
      p: {
        project: "app",
        cacheKey: "k",
        model: "m",
        generatedAt: "2026-12-18T00:00:00Z",
        outdated: false,
        modules: [moduleOf("core"), moduleOf("billing"), moduleOf("ui")],
      },
    },
    visitedProjects: [],
    visitedModules: [],
    tabs: {},
    files: {},
    flows: {},
    checkedModules: {},
    checkedFiles: {},
    selectedAnalyses: {},
    diffPath: null,
    ...change,
  };
}

function show(
  analyses: AnalysisInfo[],
  change: Partial<Workspace> = {},
  overview?: OverviewInfo | null,
  reports: Report[] = [],
  confirm = { runs: false, save: async (_confirm: boolean): Promise<void> => {} },
) {
  const answer = deferred<unknown>();
  const calls = mockCommands({
    list_reports: () => ({ reports, changed: [] }),
    start_project_analysis: () => answer.promise,
    cancel_operation: () => null,
  });
  const workspace = workspaceOf(change);
  function Pane() {
    const [collapsed, setCollapsed] = useState<string[]>([]);
    return (
      <AnalysesPanel
        workspace={workspace}
        catalog={{ analyses, error: null }}
        overview={overview}
        onCreateOverview={() => {}}
        confirmRuns={confirm.runs}
        onConfirmRunsChange={confirm.save}
        onUiChange={() => {}}
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
      />
    );
  }
  render(<Pane />);
  return calls;
}

const header = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`), expanded: true });
const run = (name: string) => screen.getByRole("button", { name: new RegExp(`^Run ${name}`) });

describe("AnalysesPanel categories", () => {
  it("shows a flat list with one analysis per category", () => {
    show([bugs, slop]);
    expect(screen.queryByText("DEFECTS")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows headers when a category has two analyses", () => {
    show([slop, over, bugs]);
    header("DESIGN");
    header("DEFECTS");
    expect(screen.getByRole("list", { name: "DESIGN" }).children).toHaveLength(2);
  });

  it("hides the rows of a collapsed category and keeps the focus on the header", () => {
    show([slop, over, bugs]);
    const design = header("DESIGN");
    design.focus();
    fireEvent.click(design);
    expect(design.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Slop")).toBeNull();
    screen.getByText("Bugs");
    expect(document.activeElement).toBe(design);
  });

  it("marks a collapsed header that holds a run and the selected row", async () => {
    show([slop, over, bugs], { selectedAnalyses: { p: "over" } });
    fireEvent.click(run("Slop"));
    await screen.findByText("Starting");
    const design = header("DESIGN");
    expect(design.querySelector(".spinner")).toBeNull();
    fireEvent.click(design);
    expect(design.querySelector(".spinner")).not.toBeNull();
    expect(design.classList.contains("bg-foreground/10")).toBe(true);
    expect(design.textContent).toContain("running");
    expect(header("DEFECTS").classList.contains("bg-foreground/10")).toBe(false);
  });
});

describe("AnalysesPanel scope", () => {
  it("runs on all modules without a check", () => {
    show([bugs]);
    screen.getByText("Runs on all 3 modules");
    screen.getByRole("button", { name: "Run Bugs on 3 modules, 3 requests" });
  });

  it("runs on the checked modules", () => {
    show([bugs], { checkedModules: { p: new Set(["core"]) } });
    screen.getByText("Runs on 1 of 3 modules");
    screen.getByRole("button", { name: "Run Bugs on 1 module, 1 request" });
  });

  it("asks for modules when the project has none", () => {
    show([bugs], { modules: { p: null } });
    screen.getByText("Identify the modules of this project first.");
    expect(screen.queryByText("Bugs")).toBeNull();
  });

  it("disables the run without a checked file", () => {
    show([bugs], { moduleId: "core", checkedFiles: { ["p\u0000core"]: new Set() } });
    screen.getByText("Select files to run an analysis");
    expect(run("Bugs").hasAttribute("disabled")).toBe(true);
  });

  it("runs on the files of the module view", () => {
    show([bugs], { moduleId: "core" });
    screen.getByText("Runs on all 2 files");
    screen.getByRole("button", { name: "Run Bugs on 2 files, 1 request" });
  });
});

describe("AnalysesPanel result", () => {
  const entry = (moduleId: string, status: "done" | "nothingFound") => ({
    moduleId,
    moduleName: moduleId,
    status,
    text: "",
    error: null,
    paths: [],
  });

  it("keeps the findings of a full run after a later run on one other module", async () => {
    const full = makeReport({
      id: "r1",
      analysis: "bugs",
      createdAt: "2026-12-19T00:00:00Z",
      requested: 3,
      modules: [entry("core", "done"), entry("billing", "nothingFound"), entry("ui", "nothingFound")],
    });
    const single = makeReport({
      id: "r2",
      analysis: "bugs",
      createdAt: "2026-12-20T00:00:00Z",
      modules: [entry("billing", "nothingFound")],
    });
    show([bugs], {}, undefined, [single, full]);
    await screen.findByText(/^Findings in 1 of 3/);
  });
});

describe("AnalysesPanel confirmation", () => {
  const started = (calls: ReturnType<typeof show>) => callsOf(calls, "start_project_analysis").length;
  const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
  const confirmOn = (save = vi.fn(async (_confirm: boolean): Promise<void> => {})) => ({ runs: true, save });

  it("starts a run on several modules only after the user confirms it", async () => {
    const confirm = confirmOn();
    const calls = show([bugs], {}, undefined, [], confirm);
    fireEvent.click(run("Bugs"));
    screen.getByRole("dialog", { name: "Run Bugs on 3 modules?" });
    await click("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(started(calls)).toBe(0);

    fireEvent.click(run("Bugs"));
    await click("Run");
    expect(started(calls)).toBe(1);
    expect(confirm.save).not.toHaveBeenCalled();
  });

  it("saves the choice not to ask again only with a confirmed run", async () => {
    const confirm = confirmOn();
    const calls = show([bugs], {}, undefined, [], confirm);
    fireEvent.click(run("Bugs"));
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Cancel");
    expect(confirm.save).not.toHaveBeenCalled();

    fireEvent.click(run("Bugs"));
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Run");
    expect(confirm.save).toHaveBeenCalledExactlyOnceWith(false);
    expect(started(calls)).toBe(1);
  });

  it("starts the run and tells when the choice was not saved", async () => {
    const calls = show([bugs], {}, undefined, [], confirmOn(vi.fn(async () => Promise.reject("Disk full"))));
    fireEvent.click(run("Bugs"));
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Run");
    expect(screen.getByRole("alert").textContent).toBe("The choice was not saved. Disk full");
    expect(started(calls)).toBe(1);
  });

  it("does not ask for one request or when the user turned it off", async () => {
    const one = show([bugs], { checkedModules: { p: new Set(["core"]) } }, undefined, [], confirmOn());
    await act(async () => fireEvent.click(run("Bugs")));
    expect(started(one)).toBe(1);
    cleanup();
    const files = show([bugs], { moduleId: "core" }, undefined, [], confirmOn());
    await act(async () => fireEvent.click(run("Bugs")));
    expect(started(files)).toBe(1);
    cleanup();
    const off = show([bugs]);
    await act(async () => fireEvent.click(run("Bugs")));
    expect(started(off)).toBe(1);
  });
});

describe("AnalysesPanel run all", () => {
  const all = () => screen.getByRole("button", { name: /^Run all/ });
  const started = (calls: ReturnType<typeof show>) => callsOf(calls, "start_project_analysis");

  it("asks once for the total, then queues every analysis", async () => {
    const calls = show([bugs, slop], {}, undefined, [], { runs: true, save: async () => {} });
    fireEvent.click(screen.getByRole("button", { name: "Run all: 2 analyses on 3 modules, 6 requests" }));
    const dialog = screen.getByRole("dialog", { name: "Run 2 analyses on 3 modules?" });
    expect(dialog.textContent).toContain("6 requests");
    expect(started(calls)).toHaveLength(0);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Run" })));
    expect(started(calls).map((c) => c.args)).toMatchObject([{ analysisId: "bugs" }]);
    screen.getByText("Queued");
    expect(all().hasAttribute("disabled")).toBe(true);

    // the running one comes first; its cancel goes to the backend, the queued one just goes
    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[1]));
    expect(screen.queryByText("Queued")).toBeNull();
    expect(callsOf(calls, "cancel_operation")).toHaveLength(0);
  });

  it("runs on the checked files of a module", () => {
    show([bugs, slop], { moduleId: "core" });
    screen.getByRole("button", { name: "Run all: 2 analyses on 2 files, 2 requests" });
  });

  it("shows disabled while nothing can run", () => {
    show([bugs], { projectId: null });
    expect(all().hasAttribute("disabled")).toBe(true);
    cleanup();
    show([bugs], { modules: { p: null } });
    expect(all().hasAttribute("disabled")).toBe(true);
    cleanup();
    show([]);
    expect(all().hasAttribute("disabled")).toBe(true);
  });
});

describe("AnalysesPanel cancel", () => {
  it("cancels a run in progress, and a double-click does not cancel", async () => {
    const calls = show([bugs, slop]);
    fireEvent.click(run("Bugs"));
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    expect(run("Slop").hasAttribute("disabled")).toBe(true);
    fireEvent.click(cancel, { detail: 2 });
    expect(callsOf(calls, "cancel_operation")).toHaveLength(0);
    fireEvent.click(cancel, { detail: 1 });
    await waitFor(() => expect(callsOf(calls, "cancel_operation")).toHaveLength(1));
  });

  it("drops a run that waits for the overview", async () => {
    const calls = show([bugs], {}, null);
    await act(async () => fireEvent.click(run("Bugs")));
    screen.getByText("Waits for the overview");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    screen.getByText("Not run · needless code");
    expect(callsOf(calls, "start_project_analysis")).toHaveLength(0);
  });
});
