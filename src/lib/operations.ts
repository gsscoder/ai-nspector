import { useSyncExternalStore } from "react";
import {
  cancelOperation as cancelBackend,
  onChatDelta,
  onModulesProgress,
  onProjectAnalysisProgress,
  onPromptStats,
} from "@/api";
import { toastManager, WAITING_TOAST_ID } from "@/lib/toasts";
import type { PersistedTask, ProjectAnalysisProgress, PromptStats } from "@/types";

// What the caller says about a task. `key` is the busy slot: one task per key runs, the next ones queue.
export interface TaskMeta {
  title: string;
  repoRoot: string;
  repoName: string;
  key: string;
  projectId?: string;
  moduleId?: string;
  analysisId?: string; // of an analysis run, while it is busy
  reportId?: string; // the saved report the task opens
  onOpen?: () => void; // selects the tab or flow of a task without a report
  kind?: "modules" | "findings"; // what the streamed text holds: module JSON or markdown findings
  lastDurationSecs?: number; // seconds of the previous run
}

export type TaskState =
  | { kind: "waiting" } // for the repo overview
  | { kind: "queued" } // for the running task with the same key
  | { kind: "running" }
  | { kind: "done"; durationSecs: number; summary: string }
  | { kind: "failed"; error: string }
  | { kind: "cancelled"; summary?: string };

export interface Task extends TaskMeta {
  id: number;
  startedAt: number; // Date.now() at start
  stage: string;
  stats: PromptStats | null;
  streamed: string; // text of the current model call
  analysis: ProjectAnalysisProgress | null;
  state: TaskState;
  onCreateOverview?: () => void; // opens the overview dialog of the task's repo
  expanded?: boolean; // the user's choice for the details; unset follows the state: open while running
  seen?: boolean; // the user saw the finished task; not saved
  startSeen?: boolean; // the Tasks pane showed the task while it ran; not saved
}

interface RunOptions<T> {
  summary?: (result: T) => string;
  cancelled?: (result: T) => boolean; // a result can report that the run was cancelled
  failure?: (result: T) => string | undefined; // the error of a result with failed parts
  reportId?: (result: T) => string | undefined; // the report the run saved
  nothingFound?: (result: T) => boolean; // a done run without findings, which only a toast reports
  onCreateOverview?: () => void; // when set, the task waits for the repo overview before it runs
}

// Newest first.
let tasks: Task[] = [];
let nextId = 1;

// An id for a cancellable backend call that is not a task.
export const newOperationId = () => nextId++;
const subscribers = new Set<() => void>();
// Per waiting or queued task: true lets it go on, false drops it.
const pendingResolvers = new Map<number, (start: boolean) => void>();

const MAX_PERSISTED_TASKS = 30;
const MAX_PERSISTED_STREAMED_CHARS = 8000;

const isWaiting = (task: Task) => task.state.kind === "waiting";
// Holds its busy key.
export const isBusy = (task: Task) => isWaiting(task) || task.state.kind === "queued" || task.state.kind === "running";

// Finished tasks are immutable (only running ones receive events), so a changed reference means a changed task.
let finishedTasks: Task[] = [];
let persistedTasks: PersistedTask[] = [];

function toPersisted(task: Task): PersistedTask[] {
  const { state } = task;
  if (state.kind === "waiting" || state.kind === "queued" || state.kind === "running") return [];
  return [
    {
      id: task.id,
      title: task.title,
      repoRoot: task.repoRoot,
      repoName: task.repoName,
      key: task.key,
      projectId: task.projectId,
      moduleId: task.moduleId,
      reportId: task.reportId,
      kind: task.kind,
      lastDurationSecs: task.lastDurationSecs,
      startedAt: task.startedAt,
      stage: task.stage,
      stats: task.stats ?? undefined,
      // a cut inside a surrogate pair leaves a half that Rust rejects
      streamed: task.streamed.slice(-MAX_PERSISTED_STREAMED_CHARS).replace(/^[\uDC00-\uDFFF]/, ""),
      analysis: task.analysis ?? undefined,
      state,
      expanded: task.expanded,
    },
  ];
}

// Keeps the persisted snapshot stable while running tasks stream.
function refreshPersisted(next: Task[]) {
  const nextFinished = next
    .filter((t) => !isBusy(t))
    .slice(0, MAX_PERSISTED_TASKS);
  if (nextFinished.length === finishedTasks.length && nextFinished.every((t, i) => t === finishedTasks[i])) return;
  finishedTasks = nextFinished;
  persistedTasks = nextFinished.flatMap(toPersisted);
}

// The notice points to the newest waiting task and closes with the last one; `update` never reopens a dismissed notice.
function syncWaitingToast(next: Task[]) {
  const before = tasks.find(isWaiting);
  const after = next.find(isWaiting);
  if (before === after) return;
  if (after) toastManager.update(WAITING_TOAST_ID, { data: { kind: "waiting", task: after } });
  else toastManager.close(WAITING_TOAST_ID);
}

function setTasks(next: Task[]) {
  syncWaitingToast(next);
  tasks = next;
  refreshPersisted(next);
  subscribers.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

// Events and results of a task that was removed or already finished are ignored.
function updateRunning(id: number, change: (task: Task) => Task) {
  setTasks(tasks.map((t) => (t.id === id && t.state.kind === "running" ? change(t) : t)));
}

// `error` also reports a run that ends as done but has failed parts. A removed task raises no notice.
function finish(id: number, state: TaskState, error = state.kind === "failed" ? state.error : undefined) {
  updateRunning(id, (t) => {
    if (error !== undefined) {
      const data = { kind: "failed", title: `${t.title} failed`, detail: error } as const;
      toastManager.add({ data, priority: "high", timeout: 8000 });
    }
    return { ...t, state };
  });
}

const untilResolved = (id: number) => new Promise<boolean>((resolve) => pendingResolvers.set(id, resolve));

// Does nothing for a task that neither waits nor queues.
function resolvePending(id: number, start: boolean) {
  pendingResolvers.get(id)?.(start);
  pendingResolvers.delete(id);
}

const setRunning = (id: number) =>
  setTasks(tasks.map((t) => (t.id === id ? { ...t, startedAt: Date.now(), state: { kind: "running" } } : t)));

// The task that held the key ended: the oldest queued one takes it.
function startNextQueued(key: string) {
  if (isOperationRunning(key)) return;
  const next = tasks.filter((t) => t.key === key && t.state.kind === "queued").pop();
  if (!next) return;
  setRunning(next.id);
  resolvePending(next.id, true);
}

export function startWaitingOperations(repoRoot: string) {
  // oldest first, so they run in the order the user started them
  for (const t of [...tasks].reverse()) {
    if (t.repoRoot === repoRoot && isWaiting(t)) resolvePending(t.id, true);
  }
}

// Resolves to null when the call failed or was cancelled; the error stays in the task.
export async function runOperation<T>(
  meta: TaskMeta,
  call: (opId: number) => Promise<T>,
  { summary, cancelled, failure, reportId, nothingFound, onCreateOverview }: RunOptions<T> = {},
): Promise<T | null> {
  const id = nextId++;
  const freeState = (): TaskState => ({ kind: isOperationRunning(meta.key) ? "queued" : "running" });
  const task: Task = {
    ...meta,
    id,
    startedAt: Date.now(),
    stage: "Starting",
    stats: null,
    streamed: "",
    analysis: null,
    state: onCreateOverview ? { kind: "waiting" } : freeState(),
    onCreateOverview,
  };
  setTasks([task, ...tasks]);
  if (onCreateOverview) {
    const overviewReady = untilResolved(id);
    toastManager.add({ id: WAITING_TOAST_ID, data: { kind: "waiting", task }, timeout: 8000 });
    if (!(await overviewReady)) return null;
    const state = freeState();
    setTasks(tasks.map((t) => (t.id === id ? { ...t, startedAt: Date.now(), state } : t)));
  }
  if (tasks.some((t) => t.id === id && t.state.kind === "queued") && !(await untilResolved(id))) return null;
  const startedAt = Date.now();
  try {
    const result = await call(id);
    const saved = reportId?.(result);
    if (saved !== undefined) updateRunning(id, (t) => ({ ...t, reportId: saved }));
    if (cancelled?.(result)) {
      finish(id, { kind: "cancelled", summary: summary?.(result) });
    } else {
      const durationSecs = Math.round((Date.now() - startedAt) / 1000);
      // a removed task raises no notice
      if (nothingFound?.(result) && tasks.some((t) => t.id === id)) {
        const data = { kind: "nothingFound", title: "No findings", detail: meta.title } as const;
        toastManager.add({ data, timeout: 8000 });
      }
      finish(id, { kind: "done", durationSecs, summary: summary?.(result) ?? "" }, failure?.(result));
    }
    return result;
  } catch (e) {
    finish(id, String(e) === "Cancelled" ? { kind: "cancelled" } : { kind: "failed", error: String(e) });
    return null;
  } finally {
    startNextQueued(meta.key);
  }
}

export function cancelOperation(id: number) {
  void cancelBackend(id);
}

export function removeOperation(id: number) {
  resolvePending(id, false);
  setTasks(tasks.filter((t) => t.id !== id));
}

export const MAX_UNCLEARED_TASKS = 8;
const KEPT_SHARE = 0.3;

const isToday = (time: number) => new Date(time).toDateString() === new Date().toDateString();

// Keeps the finished tasks of today, or the newest 30% when the day does not separate them. Busy tasks always stay.
export function clearOlderOperations() {
  const finished = tasks.filter((t) => !isBusy(t));
  const fromToday = finished.filter((t) => isToday(t.startedAt));
  const mixedDays = fromToday.length > 0 && fromToday.length < finished.length;
  const kept = mixedDays ? fromToday : finished.slice(0, Math.ceil(finished.length * KEPT_SHARE));
  setTasks(tasks.filter((t) => isBusy(t) || kept.includes(t)));
}

export function setTaskExpanded(id: number, expanded: boolean) {
  setTasks(tasks.map((t) => (t.id === id ? { ...t, expanded } : t)));
}

const isUnseen = (task: Task) => !isBusy(task) && !task.seen;

// The Tasks pane shows: every finished task is seen. Another pane names the tasks whose result it shows.
export function markTasksSeen(shows: (task: Task) => boolean = () => true) {
  const isNewlySeen = (t: Task) => isUnseen(t) && shows(t);
  if (tasks.some(isNewlySeen)) setTasks(tasks.map((t) => (isNewlySeen(t) ? { ...t, seen: true } : t)));
}

// The Tasks pane shows: the start of every running task is seen. Its result is news again.
export function markStartsSeen() {
  const isNewlySeen = (t: Task) => t.state.kind === "running" && !t.startSeen;
  if (tasks.some(isNewlySeen)) setTasks(tasks.map((t) => (isNewlySeen(t) ? { ...t, startSeen: true } : t)));
}

// Loads the finished tasks of the last session; call once at startup. Restored tasks have no `onOpen`.
export function restoreOperations(restored: PersistedTask[]) {
  nextId = Math.max(nextId, ...restored.map((t) => t.id + 1));
  setTasks([
    ...tasks,
    ...restored
      .filter((t) => !tasks.some((existing) => existing.id === t.id))
      .map((t): Task => ({ ...t, stats: t.stats ?? null, analysis: t.analysis ?? null, seen: true })),
  ]);
}

// Cancels the running tasks of the repo and drops the waiting and queued ones.
function stopRepoTasks(repoRoot: string) {
  for (const t of tasks) {
    if (t.repoRoot !== repoRoot) continue;
    if (t.state.kind === "running") cancelOperation(t.id);
    resolvePending(t.id, false);
  }
}

// Cancels the running, waiting and queued tasks of the repo and removes all its tasks.
export function closeRepoOperations(repoRoot: string) {
  stopRepoTasks(repoRoot);
  setTasks(tasks.filter((t) => t.repoRoot !== repoRoot));
}

// The repo moved: cancels its running, waiting and queued tasks; the finished ones follow it to the new path.
export function relocateRepoOperations(oldRoot: string, newRoot: string) {
  stopRepoTasks(oldRoot);
  setTasks(
    tasks
      .filter((t) => t.repoRoot !== oldRoot || !isBusy(t))
      .map((t) => (t.repoRoot === oldRoot ? { ...t, repoRoot: newRoot } : t)),
  );
}

// Call once; returns the function that stops the listeners.
export function startOperationListeners(): () => void {
  const listeners = Promise.all([
    onModulesProgress(({ opId, stage }) => updateRunning(opId, (t) => ({ ...t, stage, streamed: "" }))),
    onChatDelta(({ opId, text }) => updateRunning(opId, (t) => ({ ...t, streamed: t.streamed + text }))),
    onPromptStats(({ opId, files, tokens }) => updateRunning(opId, (t) => ({ ...t, stats: { files, tokens } }))),
    onProjectAnalysisProgress(({ opId, index, total, moduleName }) =>
      updateRunning(opId, (t) => ({ ...t, analysis: { index, total, moduleName } })),
    ),
  ]);
  return () => {
    void listeners.then((unlisten) => unlisten.forEach((u) => u()));
  };
}

export const useOperations = () => useSyncExternalStore(subscribe, () => tasks);

// A value derived from the tasks. It must be a primitive: the tasks change with each streamed text part, and only
// a change of the value renders the caller again.
export const useTasksValue = <T extends number | boolean>(select: (tasks: Task[]) => T) =>
  useSyncExternalStore(subscribe, () => select(tasks));

// Finished tasks for the session file; keeps its identity while running tasks stream.
export const usePersistedTasks = () => useSyncExternalStore(subscribe, () => persistedTasks);

export const isOperationRunning = (key: string) => tasks.some((t) => t.key === key && t.state.kind === "running");

export const useOperationRunning = (key: string) => useSyncExternalStore(subscribe, () => isOperationRunning(key));

export const useOperationBusy = (key: string) =>
  useSyncExternalStore(subscribe, () => tasks.some((t) => t.key === key && isBusy(t)));

// Any task of the repo waits or runs.
export const useRepoBusy = (repoRoot: string) =>
  useSyncExternalStore(subscribe, () => tasks.some((t) => t.repoRoot === repoRoot && isBusy(t)));
