import { useSyncExternalStore } from "react";
import {
  cancelOperation as cancelBackend,
  onChatDelta,
  onModulesProgress,
  onProjectAnalysisProgress,
  onPromptStats,
} from "@/api";
import type { PersistedTask, ProjectAnalysisProgress, PromptStats } from "@/types";

// What the caller says about a task. `key` is the busy slot: one running task per key disables its trigger button.
export interface TaskMeta {
  title: string;
  repoRoot: string;
  repoName: string;
  key: string;
  projectId?: string;
  moduleId?: string;
  onOpen?: () => void; // selects the tab, flow or dialog the task belongs to
  kind?: "modules" | "findings"; // what the streamed text holds: module JSON or markdown findings
  lastDurationSecs?: number; // seconds of the previous run
}

export type TaskState =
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
  expanded?: boolean; // the user's choice for the details; unset follows the state: open while running
}

interface RunOptions<T> {
  summary?: (result: T) => string;
  cancelled?: (result: T) => boolean; // a result can report that the run was cancelled
}

// Newest first.
let tasks: Task[] = [];
let nextId = 1;
const subscribers = new Set<() => void>();

const MAX_PERSISTED_TASKS = 30;
const MAX_PERSISTED_STREAMED_CHARS = 8000;

// Finished tasks are immutable (only running ones receive events), so a changed reference means a changed task.
let finishedTasks: Task[] = [];
let persistedTasks: PersistedTask[] = [];

function toPersisted(task: Task): PersistedTask[] {
  const { state } = task;
  if (state.kind === "running") return [];
  return [
    {
      id: task.id,
      title: task.title,
      repoRoot: task.repoRoot,
      repoName: task.repoName,
      key: task.key,
      projectId: task.projectId,
      moduleId: task.moduleId,
      kind: task.kind,
      lastDurationSecs: task.lastDurationSecs,
      startedAt: task.startedAt,
      stage: task.stage,
      stats: task.stats ?? undefined,
      streamed: task.streamed.slice(-MAX_PERSISTED_STREAMED_CHARS),
      analysis: task.analysis ?? undefined,
      state,
      expanded: task.expanded,
    },
  ];
}

// Keeps the persisted snapshot stable while running tasks stream.
function refreshPersisted(next: Task[]) {
  const nextFinished = next.filter((t) => t.state.kind !== "running").slice(0, MAX_PERSISTED_TASKS);
  if (nextFinished.length === finishedTasks.length && nextFinished.every((t, i) => t === finishedTasks[i])) return;
  finishedTasks = nextFinished;
  persistedTasks = nextFinished.flatMap(toPersisted);
}

function setTasks(next: Task[]) {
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

function finish(id: number, state: TaskState) {
  updateRunning(id, (t) => ({ ...t, state }));
}

// Resolves to null when the call failed or was cancelled; the error stays in the task.
export async function runOperation<T>(
  meta: TaskMeta,
  call: (opId: number) => Promise<T>,
  { summary, cancelled }: RunOptions<T> = {},
): Promise<T | null> {
  const id = nextId++;
  const startedAt = Date.now();
  setTasks([
    { ...meta, id, startedAt, stage: "Starting", stats: null, streamed: "", analysis: null, state: { kind: "running" } },
    ...tasks,
  ]);
  try {
    const result = await call(id);
    if (cancelled?.(result)) {
      finish(id, { kind: "cancelled", summary: summary?.(result) });
    } else {
      finish(id, {
        kind: "done",
        durationSecs: Math.round((Date.now() - startedAt) / 1000),
        summary: summary?.(result) ?? "",
      });
    }
    return result;
  } catch (e) {
    finish(id, String(e) === "Cancelled" ? { kind: "cancelled" } : { kind: "failed", error: String(e) });
    return null;
  }
}

export function cancelOperation(id: number) {
  void cancelBackend(id);
}

export function removeOperation(id: number) {
  setTasks(tasks.filter((t) => t.id !== id));
}

export function setTaskExpanded(id: number, expanded: boolean) {
  setTasks(tasks.map((t) => (t.id === id ? { ...t, expanded } : t)));
}

// Loads the finished tasks of the last session; call once at startup. Restored tasks have no `onOpen`.
export function restoreOperations(restored: PersistedTask[]) {
  nextId = Math.max(nextId, ...restored.map((t) => t.id + 1));
  setTasks([
    ...tasks,
    ...restored
      .filter((t) => !tasks.some((existing) => existing.id === t.id))
      .map((t): Task => ({ ...t, stats: t.stats ?? null, analysis: t.analysis ?? null })),
  ]);
}

// Cancels the running tasks of the repo and removes all its tasks.
export function closeRepoOperations(repoRoot: string) {
  for (const t of tasks) {
    if (t.repoRoot === repoRoot && t.state.kind === "running") cancelOperation(t.id);
  }
  setTasks(tasks.filter((t) => t.repoRoot !== repoRoot));
}

// The repo moved: cancels its running tasks; the finished ones follow it to the new path.
export function relocateRepoOperations(oldRoot: string, newRoot: string) {
  for (const t of tasks) {
    if (t.repoRoot === oldRoot && t.state.kind === "running") cancelOperation(t.id);
  }
  setTasks(
    tasks
      .filter((t) => t.repoRoot !== oldRoot || t.state.kind !== "running")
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

// Finished tasks for the session file; keeps its identity while running tasks stream.
export const usePersistedTasks = () => useSyncExternalStore(subscribe, () => persistedTasks);

export const useOperationRunning = (key: string) =>
  useSyncExternalStore(subscribe, () => tasks.some((t) => t.key === key && t.state.kind === "running"));

export const useRunningCount = () =>
  useSyncExternalStore(subscribe, () => tasks.filter((t) => t.state.kind === "running").length);
