// Tests of the task store in operations.ts: the runOperation lifecycle, task persistence, and repo close, relocate
// and clear. Sources: the comments and code of src/lib/operations.ts, the event names in src/api.ts.
// The calls are test functions; no test reaches a backend command that calls an LLM.
import { act, renderHook } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callsOf, deferred, mockCommands } from "@/test/ipc";
import type { PersistedTask } from "@/types";

type OperationsModule = typeof import("@/lib/operations");

const REPO = "/repos/shop";
const OTHER_REPO = "/repos/blog";
const START = new Date(2026, 11, 18, 12, 0, 0).getTime();
const MAX_PERSISTED_TASKS = 30;
const MAX_PERSISTED_STREAMED_CHARS = 8000;
const DAY_MS = 24 * 60 * 60 * 1000;

let ops: OperationsModule;

// The store keeps module-level state: each test gets a fresh copy. Only Date is faked: no store logic uses timers.
beforeEach(async () => {
  vi.resetModules();
  ops = await import("@/lib/operations");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});

const meta = (title: string, repoRoot = REPO) => ({ title, repoRoot, repoName: "shop", key: `key:${title}` });

const renderOperations = () => renderHook(() => ops.useOperations());

// Runs a task that finishes at once with the given result.
const runFinished = (title: string, repoRoot = REPO) => ops.runOperation(meta(title, repoRoot), async () => title);

// Starts a task that runs until the returned deferred settles.
function runPending(title: string, repoRoot = REPO) {
  const answer = deferred<string>();
  const run = ops.runOperation(meta(title, repoRoot), () => answer.promise);
  return { answer, run };
}

// Lets the listener registrations and the fire-and-forget invokes settle.
const settle = () => act(async () => {});

const persistedTask = (id: number, title: string): PersistedTask => ({
  id,
  title,
  repoRoot: REPO,
  repoName: "shop",
  key: `key:${title}`,
  startedAt: START - DAY_MS,
  stage: "Done",
  streamed: "",
  state: { kind: "done", durationSecs: 4, summary: "restored" },
});

describe("runOperation queue", () => {
  const states = () => renderOperations().result.current.map((t) => `${t.title} ${t.state.kind}`).reverse();
  const startOne = (title: string, waits = false) => {
    const answer = deferred<string>();
    const call = vi.fn<(opId: number) => Promise<string>>(() => answer.promise);
    const run = ops.runOperation({ ...meta(title), key: "slot" }, call, waits ? { onCreateOverview: () => {} } : {});
    return { answer, call, run };
  };

  it("runs the tasks of one key one after the other, also after a failure, each timed from its start", async () => {
    const [a, b, c] = ["a", "b", "c"].map((title) => startOne(title));
    expect(states()).toEqual(["a running", "b queued", "c queued"]);
    expect(b.call).not.toHaveBeenCalled();
    vi.setSystemTime(START + 60_000);
    await act(async () => a.answer.reject("boom"));
    expect(states()).toEqual(["a failed", "b running", "c queued"]);
    vi.setSystemTime(START + 63_000);
    await act(async () => b.answer.resolve("ok"));
    expect(states()).toEqual(["a failed", "b done", "c running"]);
    expect(renderOperations().result.current[1].state).toMatchObject({ durationSecs: 3 });
    await act(async () => c.answer.resolve("ok"));
    expect(states()).toEqual(["a failed", "b done", "c done"]);
  });

  it("drops a queued task without a call and goes on with the next one", async () => {
    const [a, b, c] = ["a", "b", "c"].map((title) => startOne(title));
    const { id } = renderOperations().result.current[1];
    await act(async () => ops.removeOperation(id));
    await expect(b.run).resolves.toBeNull();
    await act(async () => a.answer.resolve("ok"));
    expect(states()).toEqual(["a done", "c running"]);
    expect(b.call).not.toHaveBeenCalled();
    expect(c.call).toHaveBeenCalledOnce();
  });

  it("queues the waiting tasks in their order when the overview is ready, and a second signal starts none", async () => {
    startOne("a", true);
    const b = startOne("b", true);
    expect(states()).toEqual(["a waiting", "b waiting"]);
    await act(async () => ops.startWaitingOperations(REPO));
    await act(async () => ops.startWaitingOperations(REPO));
    expect(states()).toEqual(["a running", "b queued"]);
    expect(b.call).not.toHaveBeenCalled();
  });

  it("starts no queued task when the repo closes", async () => {
    mockCommands({ cancel_operation: () => null });
    const a = startOne("a");
    const b = startOne("b");
    await act(async () => ops.closeRepoOperations(REPO));
    await act(async () => a.answer.reject("Cancelled"));
    await expect(b.run).resolves.toBeNull();
    expect(b.call).not.toHaveBeenCalled();
  });
});

describe("runOperation lifecycle", () => {
  it("ends done with the duration from the clock and the summary", async () => {
    // the Tasks pane shows how long the run took and what it produced
    const answer = deferred<string>();
    const call = vi.fn<(opId: number) => Promise<string>>(() => answer.promise);
    const { result } = renderOperations();

    let run: Promise<string | null> = Promise.resolve(null);
    act(() => {
      run = ops.runOperation(meta("modules"), call, { summary: (r) => `summary of ${r}` });
    });
    expect(result.current[0].state).toEqual({ kind: "running" });
    vi.setSystemTime(START + 2600);
    let returned: string | null = null;
    await act(async () => {
      answer.resolve("result");
      returned = await run;
    });

    expect(returned).toBe("result");
    expect(call).toHaveBeenCalledWith(result.current[0].id);
    expect(result.current[0].state).toEqual({ kind: "done", durationSecs: 3, summary: "summary of result" });
  });

  it.each([
    // a user cancel is not an error to show
    { name: "cancelled", rejection: "Cancelled", state: { kind: "cancelled" } },
    // the error stays in the task for the user to read
    { name: "failed with the error text", rejection: "model not found", state: { kind: "failed", error: "model not found" } },
  ])("ends $name and resolves null when the call rejects with $rejection", async ({ rejection, state }) => {
    const { result } = renderOperations();
    const { answer, run } = runPending("modules");

    let returned: string | null = "unset";
    await act(async () => {
      answer.reject(rejection);
      returned = await run;
    });

    expect(returned).toBeNull();
    expect(result.current[0].state).toEqual(state);
  });

  it("ends cancelled with the summary when the result reports a cancel", async () => {
    // a cancelled analysis still returns its partial report
    // ASSUMPTION: the result is returned, as the code does; the "null when cancelled" comment covers the rejection only
    const { result } = renderOperations();

    let returned: string | null = null;
    await act(async () => {
      returned = await ops.runOperation(meta("findings"), async () => "partial", {
        summary: () => "1 of 3 modules finished",
        cancelled: () => true,
      });
    });

    expect(returned).toBe("partial");
    expect(result.current[0].state).toEqual({ kind: "cancelled", summary: "1 of 3 modules finished" });
  });

  it("waits for the overview and resolves null without a call when the task is removed", async () => {
    // a task dropped while it waits must never reach the backend
    const call = vi.fn(async () => "never");
    const { result } = renderOperations();

    let run: Promise<string | null> = Promise.resolve("unset");
    act(() => {
      run = ops.runOperation(meta("modules"), call, { onCreateOverview: () => {} });
    });
    expect(result.current[0].state).toEqual({ kind: "waiting" });
    let returned: string | null = "unset";
    await act(async () => {
      ops.removeOperation(result.current[0].id);
      returned = await run;
    });

    expect(returned).toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect(result.current).toEqual([]);
  });

  it("starts a waiting task of the repo with startWaitingOperations and times it from the start", async () => {
    // the overview is ready: the waiting runs go on, timed without the wait
    const answer = deferred<string>();
    const call = vi.fn<(opId: number) => Promise<string>>(() => answer.promise);
    const { result } = renderOperations();
    let run: Promise<string | null> = Promise.resolve(null);
    act(() => {
      run = ops.runOperation(meta("modules"), call, { onCreateOverview: () => {} });
    });

    await act(async () => ops.startWaitingOperations(OTHER_REPO));
    expect(call).not.toHaveBeenCalled();
    vi.setSystemTime(START + 60_000);
    await act(async () => ops.startWaitingOperations(REPO));
    expect(result.current[0].state).toEqual({ kind: "running" });
    expect(result.current[0].startedAt).toBe(START + 60_000);
    vi.setSystemTime(START + 65_000);
    await act(async () => {
      answer.resolve("done");
      await run;
    });

    expect(call).toHaveBeenCalledWith(result.current[0].id);
    expect(result.current[0].state).toEqual({ kind: "done", durationSecs: 5, summary: "" });
  });
});

describe("task persistence", () => {
  it("persists only finished tasks, at most 30, newest first", async () => {
    // the session file must not grow without limit or hold a run that cannot resume
    const persisted = renderHook(() => ops.usePersistedTasks());
    await act(async () => {
      for (let i = 1; i <= MAX_PERSISTED_TASKS + 1; i++) await runFinished(`task ${i}`);
    });
    act(() => {
      runPending("running");
    });

    const ids = persisted.result.current.map((t) => t.id);
    expect(ids).toEqual(Array.from({ length: MAX_PERSISTED_TASKS }, (_, i) => MAX_PERSISTED_TASKS + 1 - i));
    expect(persisted.result.current.every((t) => t.state.kind === "done")).toBe(true);
  });

  it("keeps only the last 8000 streamed characters", async () => {
    // a long model answer would bloat the session file
    mockCommands({}, { shouldMockEvents: true });
    ops.startOperationListeners();
    await settle();
    const persisted = renderHook(() => ops.usePersistedTasks());
    const { answer, run } = runPending("modules");
    const head = "h".repeat(1000);
    const tail = "t".repeat(MAX_PERSISTED_STREAMED_CHARS);

    await act(async () => {
      await emit("chat-delta", { opId: 1, text: head + tail });
      answer.resolve("ok");
      await run;
    });

    expect(persisted.result.current).toHaveLength(1);
    expect(persisted.result.current[0].streamed).toBe(tail);
  });

  it("drops the low surrogate that the cut of the streamed text splits from its pair", async () => {
    // Rust rejects a lone surrogate, so the session would not save
    mockCommands({}, { shouldMockEvents: true });
    ops.startOperationListeners();
    await settle();
    const persisted = renderHook(() => ops.usePersistedTasks());
    const { answer, run } = runPending("modules");
    const tail = "t".repeat(MAX_PERSISTED_STREAMED_CHARS - 1);

    await act(async () => {
      await emit("chat-delta", { opId: 1, text: `h\u{1F600}${tail}` });
      answer.resolve("ok");
      await run;
    });

    expect(persisted.result.current[0].streamed).toBe(tail);
  });

  it("keeps the same persisted reference while a running task receives events", async () => {
    // a new reference would save the session on every streamed token
    mockCommands({}, { shouldMockEvents: true });
    ops.startOperationListeners();
    await settle();
    await act(async () => {
      await runFinished("finished");
    });
    const { result: tasks } = renderOperations();
    const persisted = renderHook(() => ops.usePersistedTasks());
    act(() => {
      runPending("running");
    });
    const before = persisted.result.current;

    await act(async () => {
      await emit("modules-progress", { opId: 2, stage: "Calling the model" });
      await emit("chat-delta", { opId: 2, text: "{\"modules\":" });
    });

    expect(tasks.current[0].stage).toBe("Calling the model");
    expect(tasks.current[0].streamed).toBe("{\"modules\":");
    expect(persisted.result.current).toBe(before);
    expect(before.map((t) => t.id)).toEqual([1]);
  });

  it("skips restored ids that already exist and numbers a new task above every restored id", async () => {
    // duplicate ids would mix the events of two tasks
    const { result } = renderOperations();
    act(() => ops.restoreOperations([persistedTask(5, "first"), persistedTask(9, "second")]));
    act(() => ops.restoreOperations([persistedTask(9, "duplicate"), persistedTask(12, "third")]));
    const call = vi.fn(async () => "ok");

    await act(async () => {
      await ops.runOperation(meta("new"), call);
    });

    expect(call).toHaveBeenCalledWith(13);
    expect(result.current.map((t) => [t.id, t.title])).toEqual([
      [13, "new"],
      [5, "first"],
      [9, "second"],
      [12, "third"],
    ]);
  });
});

describe("close, relocate and clear tasks", () => {
  it("cancels only the running tasks of a closed repo and removes all its tasks", async () => {
    // a closed repo must stop its backend work and leave no task behind; other repos go on
    const calls = mockCommands({ cancel_operation: () => null });
    const { result } = renderOperations();
    const running = runPending("running");
    await act(async () => {
      await runFinished("finished");
    });
    let waitingRun: Promise<string | null> = Promise.resolve("unset");
    act(() => {
      waitingRun = ops.runOperation(meta("waiting"), async () => "never", { onCreateOverview: () => {} });
    });
    runPending("other", OTHER_REPO);

    act(() => ops.closeRepoOperations(REPO));
    await settle();

    expect(callsOf(calls, "cancel_operation")).toEqual([{ cmd: "cancel_operation", args: { opId: 1 } }]);
    expect(result.current.map((t) => [t.id, t.repoRoot])).toEqual([[4, OTHER_REPO]]);
    await expect(waitingRun).resolves.toBeNull();
    running.answer.reject("Cancelled");
  });

  it("moves the finished tasks of a relocated repo to the new path and drops the busy ones", async () => {
    // finished reports stay readable after a move; running work at the old path is stopped
    const calls = mockCommands({ cancel_operation: () => null });
    const { result } = renderOperations();
    await act(async () => {
      await runFinished("finished");
      await runFinished("other finished", OTHER_REPO);
    });
    runPending("running");

    act(() => ops.relocateRepoOperations(REPO, "/moved/shop"));
    await settle();

    expect(callsOf(calls, "cancel_operation")).toEqual([{ cmd: "cancel_operation", args: { opId: 3 } }]);
    expect(result.current.map((t) => [t.id, t.repoRoot, t.state.kind])).toEqual([
      [2, OTHER_REPO, "done"],
      [1, "/moved/shop", "done"],
    ]);
  });

  it("keeps only today's finished tasks and the busy ones when the tasks span several days", async () => {
    // the day is the natural cut when it separates the tasks
    const { result } = renderOperations();
    vi.setSystemTime(START - DAY_MS);
    await act(async () => {
      await runFinished("yesterday 1");
      await runFinished("yesterday 2");
    });
    runPending("busy since yesterday");
    vi.setSystemTime(START);
    await act(async () => {
      await runFinished("today 1");
      await runFinished("today 2");
    });

    act(() => ops.clearOlderOperations());

    expect(result.current.map((t) => t.title)).toEqual(["today 2", "today 1", "busy since yesterday"]);
  });

  it("keeps the newest 30 percent, rounded up, when all tasks are from one day", async () => {
    // without a day to cut, the newest share stays; 4 finished tasks keep ceil(1.2) = 2
    const { result } = renderOperations();
    await act(async () => {
      for (let i = 1; i <= 4; i++) await runFinished(`task ${i}`);
    });
    runPending("busy");

    act(() => ops.clearOlderOperations());

    expect(result.current.map((t) => t.title)).toEqual(["busy", "task 4", "task 3"]);
  });
});

describe("useRepoBusy", () => {
  it("is true while a task of the repo waits or runs, and false for another repo and after the task ends", async () => {
    // the branch switch must not start under a running analysis, but another repo does not block it
    const { result } = renderHook(() => ({ repo: ops.useRepoBusy(REPO), other: ops.useRepoBusy(OTHER_REPO) }));
    expect(result.current).toEqual({ repo: false, other: false });

    let pending: ReturnType<typeof runPending> | undefined;
    act(() => {
      pending = runPending("busy");
    });
    expect(result.current).toEqual({ repo: true, other: false });

    await act(async () => {
      pending?.answer.resolve("done");
      await pending?.run;
    });
    expect(result.current).toEqual({ repo: false, other: false });
  });
});
