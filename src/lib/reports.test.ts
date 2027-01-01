// Tests of the shared report store in reports.ts: load races, prompt draft saves, report delete, and useNewReport.
// Sources: the comments and code of src/lib/reports.ts, the command names in src/api.ts.
// ASSUMPTION: the backend rejects with a plain string, as Tauri commands do, so the error texts hold `String(e)` of it.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callsOf, deferred, mockCommands, queued, type Deferred } from "@/test/ipc";
import { makeReport } from "@/test/fixtures";
import type { Report, ReportList } from "@/types";

type ReportsModule = typeof import("@/lib/reports");

const ROOT = "/repos/shop";
const PROJECT = "app";
const SAVE_DELAY_MS = 600;
const FLUSH_TIMEOUT_MS = 5000;

const listOf = (...reports: Report[]): ReportList => ({ reports, changed: [] });
const idsOf = (list: ReportList | null) => list?.reports.map((r) => r.id);

let reports: ReportsModule;

// The store keeps module-level state: each test gets a fresh copy.
beforeEach(async () => {
  vi.resetModules();
  reports = await import("@/lib/reports");
});

const ref = (reportId: string) => ({ repoRoot: ROOT, projectId: PROJECT, reportId });

interface TabProps {
  reports: Report[];
  shown: boolean;
  reportId?: string;
  visible?: boolean;
  scope?: import("@/lib/reports").ReportScope;
}

const PROJECT_SCOPE = { kind: "project" } as const;

// Renders the Reports tab hook of one view; the props can change with rerender.
function renderNewReport(initial: TabProps) {
  const setSelection = vi.fn();
  const hook = renderHook(
    (props: TabProps) =>
      reports.useNewReport({
        repoRoot: ROOT,
        projectId: PROJECT,
        scope: props.scope ?? PROJECT_SCOPE,
        reports: props.reports,
        shown: props.shown,
        visible: props.visible ?? true,
        selection: { reportId: props.reportId, tab: "findings" },
        setSelection,
      }),
    { initialProps: initial },
  );
  return { ...hook, setSelection };
}

// A finished run of the project view.
const publish = (report: Report) => reports.publishReport(ROOT, PROJECT_SCOPE, report);

describe("report load race", () => {
  const older = makeReport({ id: "r1", createdAt: "2026-12-17T10:00:00Z" });
  const newer = makeReport({ id: "r2", createdAt: "2026-12-18T10:00:00Z" });

  it("keeps only the answer of the newest load when an older load resolves last", async () => {
    // a stale answer must never replace a newer list (comment at loadReports)
    const first = deferred<ReportList>();
    const second = deferred<ReportList>();
    const calls = mockCommands({ list_reports: queued([first, second]) });

    const firstLoad = reports.loadReports(ROOT, PROJECT);
    const secondLoad = reports.loadReports(ROOT, PROJECT);
    second.resolve(listOf(newer, older));
    await secondLoad;
    first.resolve(listOf(older));
    await firstLoad;
    const { result } = renderHook(() => reports.useReports(ROOT, PROJECT));

    expect(idsOf(result.current.list)).toEqual(["r2", "r1"]);
    expect(result.current.error).toBeNull();
    expect(callsOf(calls, "list_reports")).toEqual([
      { cmd: "list_reports", args: { repoPath: ROOT, projectId: PROJECT } },
      { cmd: "list_reports", args: { repoPath: ROOT, projectId: PROJECT } },
    ]);
  });

  it("keeps the previous list and sets the error when a load fails", async () => {
    // a failed refresh must not hide reports the user already sees
    const ok = deferred<ReportList>();
    const failed = deferred<ReportList>();
    mockCommands({ list_reports: queued([ok, failed]) });

    ok.resolve(listOf(older));
    await reports.loadReports(ROOT, PROJECT);
    failed.reject("disk not ready");
    await reports.loadReports(ROOT, PROJECT);
    const { result } = renderHook(() => reports.useReports(ROOT, PROJECT));

    expect(idsOf(result.current.list)).toEqual(["r1"]);
    expect(result.current.error).toBe("Cannot load the reports: disk not ready");
  });

  it("keeps a report added while a load is in flight after the stale answer arrives", async () => {
    // changeList starts the load again, so the answer that predates the report is ignored
    const initial = deferred<ReportList>();
    const stale = deferred<ReportList>();
    const fresh = deferred<ReportList>();
    const calls = mockCommands({ list_reports: queued([initial, stale, fresh]) });
    initial.resolve(listOf(older));
    await reports.loadReports(ROOT, PROJECT);
    const view = renderHook(() => reports.useReports(ROOT, PROJECT));

    let staleLoad: Promise<void> = Promise.resolve();
    act(() => {
      staleLoad = reports.loadReports(ROOT, PROJECT);
    });
    act(() => publish(newer));
    expect(idsOf(view.result.current.list)).toEqual(["r2", "r1"]);

    await act(async () => {
      stale.resolve(listOf(older));
      await staleLoad;
    });
    expect(idsOf(view.result.current.list)).toEqual(["r2", "r1"]);

    await act(async () => fresh.resolve(listOf(newer, older)));
    expect(idsOf(view.result.current.list)).toEqual(["r2", "r1"]);
    expect(callsOf(calls, "list_reports")).toHaveLength(3);
  });

  it("shows a report added before the first load ends once the restarted load answers", async () => {
    // a list not loaded yet stays unloaded: the restarted load brings the report
    const stale = deferred<ReportList>();
    const fresh = deferred<ReportList>();
    const calls = mockCommands({ list_reports: queued([stale, fresh]) });
    const view = renderHook(() => reports.useReports(ROOT, PROJECT));

    act(() => publish(newer));
    expect(view.result.current.list).toBeNull();

    await act(async () => stale.resolve(listOf(older)));
    expect(view.result.current.list).toBeNull();
    await act(async () => fresh.resolve(listOf(newer, older)));

    expect(idsOf(view.result.current.list)).toEqual(["r2", "r1"]);
    expect(callsOf(calls, "list_reports")).toHaveLength(2);
  });
});

describe("prompt draft save and delete", () => {
  const draftRef = ref("r1");

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("sends one save with the last text when three edits come within the save delay", async () => {
    // saving on every keystroke would flood the backend
    const calls = mockCommands({ save_agent_prompt: () => null });

    reports.editPrompt(draftRef, "a");
    await vi.advanceTimersByTimeAsync(200);
    reports.editPrompt(draftRef, "ab");
    await vi.advanceTimersByTimeAsync(200);
    reports.editPrompt(draftRef, "abc");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    expect(callsOf(calls, "save_agent_prompt")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(callsOf(calls, "save_agent_prompt")).toEqual([
      { cmd: "save_agent_prompt", args: { repoPath: ROOT, projectId: PROJECT, reportId: "r1", prompt: "abc" } },
    ]);
  });

  it("keeps the draft with saveError and flushPrompts resolves false when the save fails", async () => {
    // the user's text must survive a failed save so it can be retried
    mockCommands({ save_agent_prompt: () => Promise.reject("read-only volume") });
    const { result } = renderHook(() => reports.usePromptDraft(draftRef));
    act(() => reports.editPrompt(draftRef, "fix the slop"));

    let flushed: boolean | undefined;
    await act(async () => {
      flushed = await reports.flushPrompts();
    });

    expect(flushed).toBe(false);
    expect(result.current?.prompt).toBe("fix the slop");
    expect(result.current?.saveError).toBe("Cannot save the prompt: read-only volume");
  });

  it("resolves flushPrompts false after the flush timeout when a save hangs", async () => {
    // closing the app must not wait forever on a backend that does not answer
    mockCommands({ save_agent_prompt: () => new Promise(() => {}) });
    reports.editPrompt(draftRef, "pending");

    let flushed: boolean | undefined;
    void reports.flushPrompts().then((value) => {
      flushed = value;
    });
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS - 1);
    expect(flushed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(flushed).toBe(false);
  });

  it("saves the pending draft before it deletes the report", async () => {
    // a save after the delete would write the report file again
    const calls = mockCommands({ save_agent_prompt: () => null, delete_report: () => null });
    reports.editPrompt(draftRef, "last words");

    await reports.removeReport(draftRef);

    expect(calls).toEqual([
      { cmd: "save_agent_prompt", args: { repoPath: ROOT, projectId: PROJECT, reportId: "r1", prompt: "last words" } },
      { cmd: "delete_report", args: { repoPath: ROOT, projectId: PROJECT, reportId: "r1" } },
    ]);
  });

  it("rethrows a delete error for a saved report", async () => {
    // the view must tell the user that a saved report still exists
    mockCommands({ delete_report: () => Promise.reject("file locked") });

    await expect(reports.removeReport(draftRef)).rejects.toBe("file locked");
  });

  it("swallows a delete error for an unsaved report and removes it from the list", async () => {
    // an unsaved report exists only in the app, so the store that refused its save may refuse its delete too
    const unsavedReport = makeReport({ id: "r9", saveError: "disk full" });
    mockCommands({
      list_reports: () => listOf(),
      delete_report: () => Promise.reject("file locked"),
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = renderHook(() => reports.useReports(ROOT, PROJECT));
    await act(async () => {});
    await act(async () => publish(unsavedReport));
    expect(idsOf(view.result.current.list)).toEqual(["r9"]);

    await act(() => reports.removeReport(ref("r9")));

    expect(logged).toHaveBeenCalledWith("file locked");
    expect(idsOf(view.result.current.list)).toEqual([]);
  });
});

describe("publishReport", () => {
  const moduleReport = (moduleId: string, status: "done" | "nothingFound") => ({
    moduleId,
    moduleName: moduleId,
    status,
    text: "",
    error: null,
    paths: [],
  });

  it("lists a report with findings in some modules, not one without findings", async () => {
    // the backend saves no report of a clean run, so a listed one would vanish with the next load
    const clean = makeReport({ id: "r1", modules: [moduleReport("a", "nothingFound")] });
    const mixed = makeReport({ id: "r2", modules: [moduleReport("a", "nothingFound"), moduleReport("b", "done")] });
    // the load a published report starts stays open: the list shows what publishReport added
    const initial = deferred<ReportList>();
    mockCommands({ list_reports: queued([initial, deferred<ReportList>()]) });
    initial.resolve(listOf());
    await reports.loadReports(ROOT, PROJECT);
    const { result } = renderHook(() => reports.useReports(ROOT, PROJECT));

    act(() => {
      publish(clean);
      publish(mixed);
    });

    expect(idsOf(result.current.list)).toEqual(["r2"]);
    expect(reports.isReportUnread(ref("r1"))).toBe(false);
  });

  it("keeps the duration of a clean run, not of a cancelled one", () => {
    const clean = { modules: [moduleReport("a", "nothingFound")] };

    publish(makeReport({ id: "r1", durationSecs: 5, ...clean }));
    publish(makeReport({ id: "r2", durationSecs: 9, cancelled: true, ...clean }));

    expect(reports.lastRunSecs(ROOT, PROJECT, PROJECT_SCOPE)).toBe(5);
  });
});

describe("useNewReport", () => {
  const current = makeReport({ id: "r1", createdAt: "2026-12-17T10:00:00Z" });
  const finished = makeReport({ id: "r2", createdAt: "2026-12-18T10:00:00Z" });

  let listAnswer: Deferred<ReportList>;
  beforeEach(() => {
    listAnswer = deferred<ReportList>();
    mockCommands({ list_reports: () => listAnswer.promise });
  });

  it("marks the new report unread without a selection change while the tab shows another report", () => {
    // the user may be reading or editing another report: a jump would lose their place
    const { result, rerender, setSelection } = renderNewReport({ reports: [current], shown: true, reportId: "r1" });

    act(() => publish(finished));
    expect(result.current).toBe(false);
    rerender({ reports: [finished, current], shown: true, reportId: "r1" });

    expect(setSelection).not.toHaveBeenCalled();
    expect(result.current).toBe(true);
  });

  it("clears the unread mark when the user selects the new report", () => {
    // the mark exists only until the user opens the report
    const { result, rerender } = renderNewReport({ reports: [current], shown: true, reportId: "r1" });
    act(() => publish(finished));
    rerender({ reports: [finished, current], shown: true, reportId: "r1" });

    rerender({ reports: [finished, current], shown: true, reportId: "r2" });
    expect(result.current).toBe(false);
    rerender({ reports: [finished, current], shown: true, reportId: "r1" });

    expect(result.current).toBe(false);
  });

  it("selects the new report on the findings tab when the tab is hidden", () => {
    // the next visit of the tab must show the run the user just finished
    const { setSelection } = renderNewReport({ reports: [current], shown: false, reportId: "r1" });

    act(() => publish(finished));

    expect(setSelection).toHaveBeenCalledTimes(1);
    expect(setSelection).toHaveBeenCalledWith({ reportId: "r2", tab: "findings" });
  });

  it("ignores a report without modules", () => {
    // a run cancelled before the first answer saves no report
    const empty = makeReport({ id: "r3", modules: [] });
    const calls = mockCommands({});
    const { result, rerender, setSelection } = renderNewReport({ reports: [current], shown: false, reportId: "r1" });

    act(() => publish(empty));
    rerender({ reports: [empty, current], shown: false, reportId: "r1" });

    expect(setSelection).not.toHaveBeenCalled();
    expect(result.current).toBe(false);
    expect(calls).toEqual([]);
  });

  it("keeps the mark while the view is not visible and clears it when it shows", () => {
    const { result, rerender } = renderNewReport({ reports: [], shown: true, visible: false });
    act(() => publish(finished));
    rerender({ reports: [finished], shown: true, visible: false });
    expect(reports.isReportUnread(ref("r2"))).toBe(true);

    rerender({ reports: [finished], shown: true });

    expect(reports.isReportUnread(ref("r2"))).toBe(false);
    expect(result.current).toBe(false);
  });

  it("selects and marks nothing in a view of another scope", () => {
    const scope = { kind: "module", moduleId: "core" } as const;
    const { result, rerender, setSelection } = renderNewReport({ reports: [current], shown: false, scope });

    act(() => publish(finished));
    rerender({ reports: [finished, current], shown: false, scope });

    expect(setSelection).not.toHaveBeenCalled();
    expect(result.current).toBe(false);
  });

  it("clears the mark when a view of another scope opens the report", () => {
    const home = renderNewReport({ reports: [current], shown: false, reportId: "r1" });
    act(() => publish(finished));
    home.rerender({ reports: [finished, current], shown: false, reportId: "r1" });
    expect(home.result.current).toBe(true);

    renderNewReport({
      reports: [finished, current],
      shown: true,
      reportId: "r2",
      scope: { kind: "module", moduleId: "core" },
    });

    expect(home.result.current).toBe(false);
  });

  it("selects nothing in a view that mounts after the run finished", () => {
    act(() => publish(finished));

    const { setSelection } = renderNewReport({ reports: [finished, current], shown: false, reportId: "r1" });

    expect(setSelection).not.toHaveBeenCalled();
  });
});
