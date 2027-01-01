// Tests of the analysis run that all triggers share: scope, task, overview wait, last duration and published report.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { makeReport } from "@/test/fixtures";
import { callsOf, mockCommands } from "@/test/ipc";
import type { AnalysisRun, AnalysisTarget } from "@/lib/analysisRun";
import type { AnalysisInfo, Module, Report } from "@/types";

let runs: typeof import("@/lib/analysisRun");
let operations: typeof import("@/lib/operations");
let reports: typeof import("@/lib/reports");

// The stores keep module-level state: each test gets fresh copies.
beforeEach(async () => {
  vi.resetModules();
  runs = await import("@/lib/analysisRun");
  operations = await import("@/lib/operations");
  reports = await import("@/lib/reports");
});

const analysis: AnalysisInfo = { id: "bugs", name: "Bugs", category: { id: "defects", name: "Defects" }, hint: "", description: "" };
const moduleRun = (ids: string[], moduleCount = 8): AnalysisTarget => ({
  kind: "modules",
  modules: ids.map((id) => ({ id, name: id.toUpperCase() })),
  moduleCount,
});
const project = moduleRun(["a", "b"]);
const files: AnalysisTarget = {
  kind: "files",
  moduleId: "a",
  moduleName: "Core",
  modulesGeneratedAt: "first",
  paths: ["a.ts"],
  fileCount: 1,
};

const request = (target: AnalysisTarget, change: Partial<AnalysisRun> = {}): AnalysisRun => ({
  repoRoot: "/repo",
  repoName: "repo",
  projectId: "app",
  projectName: "app",
  analysis,
  target,
  overview: undefined,
  onCreateOverview: () => {},
  ...change,
});

const mockRun = (answer: Partial<Report> = {}) =>
  mockCommands({
    start_project_analysis: () => makeReport({ id: "r1", durationSecs: 42, ...answer }),
    list_reports: () => ({ reports: [], changed: [] }),
  });

const tasks = () => renderHook(() => operations.useOperations()).result.current;

describe("runAnalysis", () => {
  it("runs on the modules in the busy slot of the project and publishes the report unread", async () => {
    const calls = mockRun();

    await runs.runAnalysis(request(project));

    expect(callsOf(calls, "start_project_analysis")[0].args).toMatchObject({ analysisId: "bugs", moduleIds: ["a", "b"] });
    expect(tasks()[0]).toMatchObject({ title: "Bugs analysis of modules A, B in app", key: "analysis:/repo:app" });
    expect(reports.isReportUnread({ repoRoot: "/repo", projectId: "app", reportId: "r1" })).toBe(true);
  });

  it("sends the files of one module", async () => {
    const calls = mockRun();

    await runs.runAnalysis(request(files));

    expect(callsOf(calls, "start_project_analysis")[0].args).toMatchObject({ moduleIds: ["a"], files: ["a.ts"] });
    expect(tasks()[0]).toMatchObject({ title: "Bugs analysis of module Core in app", moduleId: "a" });
  });

  it.each([
    { target: moduleRun(["a"]), subject: "module A" },
    { target: moduleRun(["a", "b", "c"], 3), subject: "modules A, B, C" },
    { target: moduleRun(["a", "b", "c", "d", "e"]), subject: "5 of 8 modules" },
    { target: moduleRun(["a", "b", "c", "d"], 4), subject: "all 4 modules" },
    { target: { ...files, fileCount: 5, paths: ["a.ts", "b.ts"] }, subject: "2 of 5 files of module Core" },
  ])("names $subject in the task title", async ({ target, subject }) => {
    mockRun();

    await runs.runAnalysis(request(target));

    expect(tasks()[0].title).toBe(`Bugs analysis of ${subject} in app`);
  });

  it("waits for the overview when the repo has none", async () => {
    const calls = mockRun();

    void runs.runAnalysis(request(project, { overview: null }));

    expect(tasks()[0].state.kind).toBe("waiting");
    expect(callsOf(calls, "start_project_analysis")).toHaveLength(0);
    operations.startWaitingOperations("/repo");
    await vi.waitFor(() => expect(tasks()[0].state.kind).toBe("done"));
  });

  it("gives a project run the last duration only for the same number of modules", async () => {
    mockRun();
    await runs.runAnalysis(request(project));

    await runs.runAnalysis(request(moduleRun(["a"])));
    expect(tasks()[0].lastDurationSecs).toBeUndefined();

    await runs.runAnalysis(request(moduleRun(["a"])));
    expect(tasks()[0].lastDurationSecs).toBe(42);
  });

  it("keeps the last duration of a module until new modules or the repo closes", async () => {
    mockRun();
    await runs.runAnalysis(request(files));

    await runs.runAnalysis(request(files));
    expect(tasks()[0].lastDurationSecs).toBe(42);

    await runs.runAnalysis(request({ ...files, modulesGeneratedAt: "second" }));
    expect(tasks()[0].lastDurationSecs).toBeUndefined();

    runs.forgetAnalysisRuns("/repo");
    await runs.runAnalysis(request(files));
    expect(tasks()[0].lastDurationSecs).toBeUndefined();
  });

  it("does not take the duration of a cancelled run", async () => {
    mockRun({ cancelled: true });
    await runs.runAnalysis(request(files));

    await runs.runAnalysis(request(files));

    expect(tasks()[0].lastDurationSecs).toBeUndefined();
  });
});

describe("scope", () => {
  const modules: Module[] = ["a", "b"].map((id) => ({ id, name: id, purpose: "", files: [] }));

  it("takes all modules without a check, else the checked ones", () => {
    expect(runs.checkedModules(modules, new Set()).map((m) => m.id)).toEqual(["a", "b"]);
    expect(runs.checkedModules(modules, new Set(["b", "gone"])).map((m) => m.id)).toEqual(["b"]);
  });

  it("checks all files without a stored choice", () => {
    const list = [{ path: "a.ts", primary: true }];
    expect([...runs.checkedPaths(list, undefined)]).toEqual(["a.ts"]);
    expect(runs.checkedPaths(list, new Set()).size).toBe(0);
  });
});
