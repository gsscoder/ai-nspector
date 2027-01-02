// Tests of the marks of the right sidebar: priority, the tabs an event marks, and what a visible pane or a restart clears.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RightPane } from "@/components/RightSidebar";
import type { Workspace } from "@/lib/workspaces";
import { makeRepo, makeReport, makeWorkspace } from "@/test/fixtures";
import { deferred, mockCommands } from "@/test/ipc";
import type { ChangedFile, Report } from "@/types";

type Operations = typeof import("@/lib/operations");
type Reports = typeof import("@/lib/reports");
type Marks = typeof import("@/lib/marks");

let operations: Operations;
let reports: Reports;
let marks: Marks;

// The stores keep module-level state: each test gets a fresh copy.
beforeEach(async () => {
  vi.resetModules();
  operations = await import("@/lib/operations");
  reports = await import("@/lib/reports");
  marks = await import("@/lib/marks");
  mockCommands({ list_reports: () => ({ reports: [], changed: [] }) });
});

const OPEN = "/repos/open";

function workspaceOf(change: Partial<Workspace> = {}): Workspace {
  return makeWorkspace({
    repo: makeRepo({ root: OPEN, name: "open" }),
    git: null,
    overviewState: { kind: "missing" },
    projectId: "app",
    ...change,
  });
}

interface Props {
  workspace: Workspace;
  visible?: RightPane;
}

function renderMarks(initial: Props = { workspace: workspaceOf() }) {
  return renderHook((props: Props) => marks.useSidebarMarks([props.workspace], OPEN, props.visible), {
    initialProps: initial,
  });
}

// Starts a task that ends when the returned call is resolved or rejected.
function start(meta: { key: string; repoRoot?: string; projectId?: string }, waits = false) {
  const call = deferred<string>();
  act(() => {
    void operations.runOperation(
      { title: meta.key, repoName: "repo", repoRoot: OPEN, ...meta },
      () => call.promise,
      { onCreateOverview: waits ? () => {} : undefined },
    );
  });
  return call;
}

// A run of the open project.
const analysis = () => start({ key: `analysis:${OPEN}:app`, projectId: "app" });

const publish = (report: Report) => act(() => reports.publishReport(OPEN, { kind: "project" }, report));

describe("sidebar marks of tasks", () => {
  it("shows the strongest of failed, waiting, running and new", async () => {
    const { result } = renderMarks();
    const done = start({ key: "a" });
    const running = start({ key: "b" });
    await act(async () => done.resolve(""));
    expect(result.current.tasks).toEqual({ kind: "running", label: "Tasks, running" });
    start({ key: "c" }, true);
    expect(result.current.tasks?.kind).toBe("waiting");
    await act(async () => running.reject("boom"));
    expect(result.current.tasks).toEqual({ kind: "failed", label: "Tasks, 1 failed" });
    expect(marks.strongestMark(result.current)).toBe(result.current.tasks);
  });

  it("marks Tasks, never Analyses, for an analysis of the open project", async () => {
    const { result } = renderMarks({ workspace: workspaceOf(), visible: "analyses" });
    const run = analysis();
    expect(result.current.tasks).toEqual({ kind: "running", label: "Tasks, running" });
    expect(result.current.analyses).toBeUndefined();
    await act(async () => run.resolve(""));
    publish(makeReport({ id: "r1" }));
    expect(result.current.tasks).toEqual({ kind: "new", label: "Tasks, new result" });
    expect(result.current.analyses).toBeUndefined();
  });

  it("marks Tasks for a queued run only through the running one", async () => {
    const { result } = renderMarks();
    const first = analysis();
    const second = analysis();
    await act(async () => first.resolve(""));
    expect(result.current.tasks?.kind).toBe("running");
    await act(async () => second.resolve(""));
    expect(result.current.tasks?.kind).toBe("new");
  });

  it("marks Tasks with a dot for a started overview until the Tasks pane shows, and again for its result", async () => {
    const { result, rerender } = renderMarks({ workspace: workspaceOf(), visible: "overview" });
    const run = start({ key: `overview:${OPEN}` });
    expect(result.current.overview?.kind).toBe("running");
    expect(result.current.tasks).toEqual({ kind: "new", label: "Tasks, new task" });

    rerender({ workspace: workspaceOf(), visible: "tasks" });
    expect(result.current.tasks).toBeUndefined();
    act(() => operations.markStartsSeen());
    rerender({ workspace: workspaceOf(), visible: "overview" });
    expect(result.current.tasks).toBeUndefined();

    await act(async () => run.resolve(""));
    expect(result.current.tasks).toEqual({ kind: "new", label: "Tasks, new result" });
  });

  it("clears the finished tasks when the Tasks pane saw them", async () => {
    const { result, rerender } = renderMarks();
    const run = start({ key: "a" });
    await act(async () => run.reject("boom"));
    rerender({ workspace: workspaceOf(), visible: "tasks" });
    expect(result.current.tasks).toBeUndefined();
    act(() => operations.markTasksSeen());
    rerender({ workspace: workspaceOf() });
    expect(result.current.tasks).toBeUndefined();
  });

  it("marks Tasks for an overview that finished in the visible Overview pane, until the Tasks pane shows", async () => {
    const { result, rerender } = renderMarks({ workspace: workspaceOf(), visible: "overview" });
    const run = start({ key: `overview:${OPEN}` });
    await act(async () => run.resolve(""));
    expect(result.current.tasks).toEqual({ kind: "new", label: "Tasks, new result" });
    rerender({ workspace: workspaceOf() });
    rerender({ workspace: workspaceOf(), visible: "overview" });
    expect(result.current.tasks?.kind).toBe("new");

    rerender({ workspace: workspaceOf(), visible: "tasks" });
    expect(result.current.tasks).toBeUndefined();
    act(() => operations.markTasksSeen());
    rerender({ workspace: workspaceOf() });
    expect(result.current.tasks).toBeUndefined();
  });

  it("clears the mark of a finished analysis when a view opens its report", async () => {
    const { result } = renderMarks();
    const report = makeReport({ id: "r1" });
    await act(async () => {
      await operations.runOperation(
        { title: "a", repoName: "repo", repoRoot: OPEN, key: "a", projectId: "app" },
        async () => report,
        reports.REPORT_RUN,
      );
    });
    publish(report);
    expect(result.current.tasks?.kind).toBe("new");
    renderHook(() =>
      reports.useNewReport({
        repoRoot: OPEN,
        projectId: "app",
        scope: { kind: "project" },
        reports: [report],
        shown: true,
        visible: true,
        selection: { reportId: "r1", tab: "findings" },
        setSelection: () => {},
      }),
    );
    expect(result.current.tasks).toBeUndefined();
  });

  it("keeps the Tasks mark of a failed analysis after a change of the project", async () => {
    const { result, rerender } = renderMarks({ workspace: workspaceOf(), visible: "analyses" });
    const run = analysis();
    await act(async () => run.reject("boom"));
    rerender({ workspace: workspaceOf({ projectId: null }) });
    expect(result.current.tasks?.kind).toBe("failed");
  });

  it("gives no mark for a restored or a cancelled task", async () => {
    const { result } = renderMarks();
    act(() =>
      operations.restoreOperations([
        {
          id: 1,
          title: "old",
          repoRoot: OPEN,
          repoName: "open",
          key: "a",
          startedAt: 0,
          stage: "",
          streamed: "",
          state: { kind: "failed", error: "old" },
        },
      ]),
    );
    const run = start({ key: "b" });
    await act(async () => run.reject("Cancelled"));
    publish(makeReport({ id: "r1", cancelled: true }));
    expect(marks.strongestMark(result.current)).toBeUndefined();
  });
});

describe("sidebar marks of the overview and the changes", () => {
  const ready = (generatedAt: string) =>
    workspaceOf({ overviewState: { kind: "ready", info: { generatedAt, files: [] } } });
  const changed = (...files: ChangedFile[]) =>
    workspaceOf({ git: { branch: "main", commit: null, committedAt: null, changes: { total: files.length, files } } });
  const file: ChangedFile = { path: "a.ts", status: "modified", added: 1, deleted: 0 };

  it("marks a new overview until the pane shows, and an unverified one", () => {
    const { result, rerender } = renderMarks({ workspace: ready("1") });
    expect(result.current.overview).toBeUndefined();
    rerender({ workspace: ready("2") });
    expect(result.current.overview?.kind).toBe("new");
    rerender({ workspace: ready("2"), visible: "overview" });
    rerender({ workspace: ready("2") });
    expect(result.current.overview).toBeUndefined();
    rerender({ workspace: workspaceOf({ overviewState: { kind: "changed" } }), visible: "overview" });
    expect(result.current.overview?.kind).toBe("waiting");
  });

  it("marks changes that differ from the list last seen; the first list is the baseline", () => {
    const { result, rerender } = renderMarks({ workspace: changed(file) });
    expect(result.current.changes).toBeUndefined();
    const edited = changed({ ...file, added: 2 });
    rerender({ workspace: edited });
    expect(result.current.changes).toEqual({ kind: "changed", label: "Changes, changed" });
    rerender({ workspace: edited, visible: "changes" });
    rerender({ workspace: edited });
    expect(result.current.changes).toBeUndefined();
  });
});
