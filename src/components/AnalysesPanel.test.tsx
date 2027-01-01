// Tests of the Analyses pane: categories and their collapse, the scope line, and the runs its buttons start.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import AnalysesPanel from "@/components/AnalysesPanel";
import { ALL_CONFIRMATIONS, ConfirmationsContext, type ConfirmationChoices } from "@/lib/confirmations";
import type { Workspace } from "@/lib/workspaces";
import { makeModulesFile, makeProject, makeRepo, makeReport, makeWorkspace } from "@/test/fixtures";
import { callsOf, deferred, mockCommands } from "@/test/ipc";
import type { AnalysisInfo, Module, OverviewInfo } from "@/types";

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
  return makeWorkspace({
    repo: makeRepo({
      root: `/repo${repoCount++}`,
      projects: [makeProject("p", { name: "app", root: "", role: "library" })],
    }),
    git: null,
    projectId: "p",
    modules: { p: makeModulesFile({ modules: [moduleOf("core"), moduleOf("billing"), moduleOf("ui")] }) },
    ...change,
  });
}

// Of the pane on screen: the user changes its workspace, as with a check in the project view.
let changeWorkspace: (change: Partial<Workspace>) => void = () => {};

function show(
  analyses: AnalysisInfo[],
  change: Partial<Workspace> | "no repo" = {},
  overview?: OverviewInfo | null,
  confirm: { runs: boolean; save: ConfirmationChoices["setConfirmation"] } = { runs: false, save: () => {} },
) {
  const answer = deferred<unknown>();
  const calls = mockCommands({
    list_reports: () => ({ reports: [], changed: [] }),
    start_project_analysis: () => answer.promise,
  });
  const initial = change === "no repo" ? undefined : workspaceOf(change);
  function Pane() {
    const [workspace, setWorkspace] = useState(initial);
    const [collapsed, setCollapsed] = useState<string[]>([]);
    changeWorkspace = (next) => setWorkspace((current) => current && { ...current, ...next });
    return (
      <AnalysesPanel
        workspace={workspace}
        catalog={{ analyses, error: null }}
        overview={overview}
        onCreateOverview={() => {}}
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
      />
    );
  }
  render(
    <ConfirmationsContext.Provider
      value={{ confirmations: { ...ALL_CONFIRMATIONS, analysisRuns: confirm.runs }, setConfirmation: confirm.save }}
    >
      <Pane />
    </ConfirmationsContext.Provider>,
  );
  return { calls, finishRun: () => act(async () => answer.resolve(makeReport({ id: "r1" }))) };
}

const header = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`), expanded: true });
const run = (name: string) => screen.getByRole("button", { name: new RegExp(`^Run ${name}`) });
const isDisabled = (element: HTMLElement) => element.hasAttribute("disabled");
const startsOf = (calls: ReturnType<typeof show>["calls"]) => callsOf(calls, "start_project_analysis");
const status = () => screen.getByRole("status").textContent;

describe("AnalysesPanel categories", () => {
  it("shows a flat list with one category", () => {
    show([slop, over]);
    expect(screen.queryByText("DESIGN")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows headers with two categories", () => {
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

  it("counts the analyses of a collapsed category", () => {
    show([slop, over, bugs]);
    fireEvent.click(header("DESIGN"));
    expect(screen.getByRole("button", { name: /^DESIGN/ }).textContent).toBe("DESIGN2");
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

  it.each([
    { name: "no repo", change: "no repo" as const, reason: "No repo open" },
    { name: "no open project", change: { projectId: null }, reason: "Open a project to run an analysis." },
    { name: "no modules", change: { modules: { p: null } }, reason: "Identify the modules of this project first." },
  ])("shows the buttons disabled with the reason for $name", ({ change, reason }) => {
    show([bugs], change);
    screen.getByText(reason);
    screen.getByText("Finds needless code");
    expect(isDisabled(run("Bugs"))).toBe(true);
  });

  it("disables the run without a checked file", () => {
    show([bugs], { moduleId: "core", checkedFiles: { ["p\u0000core"]: new Set() } });
    screen.getByText("Select files to run an analysis");
    expect(run("Bugs").hasAttribute("disabled")).toBe(true);
  });

  it("disables the run on unsaved modules", () => {
    // the backend reads the modules from the cache
    const modules = makeModulesFile({ modules: [moduleOf("core")], saveError: "disk full" });
    show([bugs], { modules: { p: modules } });
    screen.getByText("Modules are not saved: no analysis can run.");
    expect(isDisabled(run("Bugs"))).toBe(true);
  });

  it("runs on the files of the module view", () => {
    show([bugs], { moduleId: "core" });
    screen.getByText("Runs on all 2 files");
    screen.getByRole("button", { name: "Run Bugs on 2 files, 1 request" });
  });
});

describe("AnalysesPanel confirmation", () => {
  const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
  const confirmOn = () => ({ runs: true, save: vi.fn<ConfirmationChoices["setConfirmation"]>() });

  it("starts a run on several modules only after the user confirms it", async () => {
    const confirm = confirmOn();
    const { calls } = show([bugs], {}, undefined, confirm);
    fireEvent.click(run("Bugs"));
    screen.getByRole("dialog", { name: "Run Bugs on 3 modules?" });
    await click("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(startsOf(calls)).toHaveLength(0);

    fireEvent.click(run("Bugs"));
    await click("Run");
    expect(startsOf(calls)).toHaveLength(1);
    expect(confirm.save).not.toHaveBeenCalled();
  });

  it("saves the choice not to ask again only with a confirmed run", async () => {
    const confirm = confirmOn();
    const { calls } = show([bugs], {}, undefined, confirm);
    fireEvent.click(run("Bugs"));
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Cancel");
    expect(confirm.save).not.toHaveBeenCalled();

    fireEvent.click(run("Bugs"));
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Run");
    expect(confirm.save).toHaveBeenCalledExactlyOnceWith("analysisRuns", false);
    expect(startsOf(calls)).toHaveLength(1);
  });

  it.each([
    { name: "one checked module", change: { checkedModules: { p: new Set(["core"]) } }, runs: true },
    { name: "the files of one module", change: { moduleId: "core" }, runs: true },
    { name: "a user who turned it off", change: {}, runs: false },
  ])("does not ask for $name", async ({ change, runs }) => {
    const { calls } = show([bugs], change, undefined, { runs, save: () => {} });
    await act(async () => fireEvent.click(run("Bugs")));
    expect(startsOf(calls)).toHaveLength(1);
  });
});

describe("AnalysesPanel run all", () => {
  const all = () => screen.getByRole("button", { name: /^Run all/ });

  it("asks once for the total, then queues every analysis", async () => {
    const { calls } = show([bugs, slop], {}, undefined, { runs: true, save: () => {} });
    fireEvent.click(screen.getByRole("button", { name: "Run all: 2 analyses on 3 modules, 6 requests" }));
    const dialog = screen.getByRole("dialog", { name: "Run 2 analyses on 3 modules?" });
    expect(dialog.textContent).toContain("6 requests");
    expect(startsOf(calls)).toHaveLength(0);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Run" })));
    expect(startsOf(calls).map((c) => c.args)).toMatchObject([{ analysisId: "bugs" }]);
    expect(status()).toBe("1 running, 1 queued");
    expect(isDisabled(all())).toBe(false);
  });

  it("runs on the checked files of a module", () => {
    show([bugs, slop], { moduleId: "core" });
    screen.getByRole("button", { name: "Run all: 2 analyses on 2 files, 2 requests" });
  });

  it.each([
    { name: "no open project", analyses: [bugs], change: { projectId: null } },
    { name: "no modules", analyses: [bugs], change: { modules: { p: null } } },
    { name: "no analyses", analyses: [], change: {} },
  ])("shows disabled with $name", ({ analyses, change }) => {
    show(analyses, change);
    expect(isDisabled(all())).toBe(true);
  });
});

describe("AnalysesPanel runs", () => {
  const oneModule = { checkedModules: { p: new Set(["core"]) } };

  it("queues a second run during a run, which keeps its scope after a changed check", async () => {
    const { calls, finishRun } = show([bugs, slop], oneModule);
    expect(status()).toBe("");
    await act(async () => fireEvent.click(run("Bugs")));
    await act(async () => fireEvent.click(run("Slop")));
    expect(status()).toBe("1 running, 1 queued");
    expect(startsOf(calls)).toHaveLength(1);

    act(() => changeWorkspace({ checkedModules: { p: new Set(["ui", "billing"]) } }));
    await finishRun();
    expect(startsOf(calls).map((c) => c.args)).toMatchObject([
      { analysisId: "bugs", moduleIds: ["core"] },
      { analysisId: "slop", moduleIds: ["core"] },
    ]);
    expect(status()).toBe("");
  });

  it.each([
    { name: "an analysis", button: /^Run Bugs/ },
    { name: "Run all", button: /^Run all/ },
  ])("starts one run with a double-click on $name", async ({ button }) => {
    show([bugs], oneModule);
    const target = screen.getByRole("button", { name: button });
    await act(async () => fireEvent.click(target, { detail: 1 }));
    await act(async () => fireEvent.click(target, { detail: 2 }));
    expect(status()).toBe("1 running");
  });

  it("ignores the repeats of a held key", () => {
    show([bugs, slop]);
    for (const name of [/^Run Bugs/, /^Run all/]) {
      const target = screen.getByRole("button", { name });
      // false: the default, which is the click, is prevented
      expect(fireEvent.keyDown(target, { key: "Enter", repeat: true })).toBe(false);
      expect(fireEvent.keyDown(target, { key: "Enter" })).toBe(true);
    }
  });

  it("counts a run that waits for the overview", async () => {
    const { calls } = show([bugs], oneModule, null);
    await act(async () => fireEvent.click(run("Bugs")));
    expect(status()).toBe("1 waiting for the overview");
    expect(startsOf(calls)).toHaveLength(0);
  });
});

describe("AnalysesPanel row state", () => {
  const oneModule = { checkedModules: { p: new Set(["core"]) } };
  const press = (name: string) => act(async () => fireEvent.click(run(name)));
  const iconOf = (row: HTMLElement) => row.firstElementChild?.getAttribute("class") ?? "";

  function expectRow(name: string, text: string, icon: string) {
    const row = run(name);
    expect(row.textContent).toBe(`${name}${text}`);
    expect(iconOf(row)).toContain(icon);
  }

  const expectIdle = (name: string) => {
    expectRow(name, "Finds needless code", "lucide-play");
    expect(run(name).getAttribute("aria-label")).toBe(`Run ${name} on 1 module, 1 request`);
  };

  it("shows the running and the queued run, each in its own row, then returns to idle", async () => {
    const { finishRun } = show([bugs, slop], oneModule);
    await press("Bugs");
    await press("Slop");
    expectRow("Bugs", "1 running", "spinner");
    expectRow("Slop", "1 queued", "lucide-clock");
    expect(iconOf(run("Slop"))).toContain("text-muted-foreground");
    expect(run("Bugs").getAttribute("aria-label")).toBe("Run Bugs on 1 module, 1 request, 1 running");
    expect(screen.getAllByRole("status")).toHaveLength(1);

    await finishRun();
    expectIdle("Bugs");
    expectIdle("Slop");
  });

  it("counts a repeat press, and the running run keeps the icon", async () => {
    show([bugs], oneModule);
    await press("Bugs");
    await press("Bugs");
    expectRow("Bugs", "1 running, 1 queued", "spinner");
  });

  it("shows a run that waits for the overview", async () => {
    show([bugs], oneModule, null);
    await press("Bugs");
    expectRow("Bugs", "1 waiting for the overview", "lucide-clock");
    expect(iconOf(run("Bugs"))).toContain("text-amber-700");
  });

  it("does not dim a busy row that cannot run again", async () => {
    show([bugs, slop], { moduleId: "core" });
    await press("Bugs");
    act(() => changeWorkspace({ checkedFiles: { ["p\u0000core"]: new Set() } }));
    expect(isDisabled(run("Bugs"))).toBe(true);
    expect(run("Bugs").className).not.toContain("disabled:opacity-50");
    expect(run("Slop").className).toContain("disabled:opacity-50");
  });

  it("stays idle while the dialog is open and after a cancel", async () => {
    show([bugs], {}, undefined, { runs: true, save: () => {} });
    await press("Bugs");
    screen.getByRole("dialog");
    screen.getByText("Finds needless code");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    expectRow("Bugs", "Finds needless code", "lucide-play");
  });
});
