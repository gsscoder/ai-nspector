import { useContext, useEffect, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { deleteReport, listReports, saveAgentPrompt } from "@/api";
import { CoveredContext } from "@/lib/fsChanges";
import { markTasksSeen } from "@/lib/operations";
import { reportSummary } from "@/lib/project";
import type { Report, ReportList } from "@/types";

export type ReportTab = "findings" | "prompt";

// What a reports view shows; without a reportId it shows the newest report.
export interface ReportSelection {
  reportId?: string;
  moduleId?: string;
  tab: ReportTab;
}

// Which reports of a project a view lists.
export type ReportScope =
  | { kind: "project" }
  | { kind: "module"; moduleId: string }
  | { kind: "flow"; flowId: string };

export interface ReportRef {
  repoRoot: string;
  projectId: string;
  reportId: string;
}

interface ProjectReports {
  list: ReportList | null; // null until the first load succeeds
  error: string | null;
}

// An edit of an agent prompt that is not saved yet.
interface PromptDraft {
  ref: ReportRef;
  prompt: string;
  saveError: string | null;
  timer: ReturnType<typeof setTimeout>;
}

const SAVE_DELAY_MS = 600;
const FLUSH_TIMEOUT_MS = 5000;
const AGENT_PROMPT_KEY = "agent-prompt:";
const NOT_LOADED: ProjectReports = { list: null, error: null };

const projects = new Map<string, ProjectReports>();
const loads = new Map<string, symbol>(); // the newest load in flight per project
const drafts = new Map<string, PromptDraft>();
const saves = new Map<string, Promise<boolean>>();
// Reports the backend could not save, per project: they exist only here, until the app closes.
const unsaved = new Map<string, Report[]>();
const deleted = new Set<string>(); // draft keys of the reports deleted in the app
// The report a task card asked to show, until a view of the project takes it.
const requests = new Map<string, ReportSelection>();
// The report of the newest finished run, per view scope.
const finished = new Map<string, string>();
// Draft keys of the reports of finished runs that no view showed yet.
const unread = new Set<string>();
const subscribers = new Set<() => void>();
// Seconds of the last run per view scope, kept here because a clean run leaves no report.
const durations = new Map<string, number>();

const projectKey = (repoRoot: string, projectId: string) => `${repoRoot}\u0000${projectId}`;
const draftKey = ({ repoRoot, projectId, reportId }: ReportRef) => `${projectKey(repoRoot, projectId)}\u0000${reportId}`;

// The busy slot of the agent prompt task of one report.
export const agentPromptKey = ({ repoRoot, projectId, reportId }: ReportRef) =>
  `${AGENT_PROMPT_KEY}${repoRoot}:${projectId}:${reportId}`;
export const isAgentPromptKey = (key: string) => key.startsWith(AGENT_PROMPT_KEY);

function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

const notifyAll = () => subscribers.forEach((notify) => notify());

function setProject(key: string, next: ProjectReports) {
  projects.set(key, next);
  notifyAll();
}

function changeList(repoRoot: string, projectId: string, change: (list: ReportList) => ReportList) {
  const key = projectKey(repoRoot, projectId);
  const current = projects.get(key);
  // a list not loaded yet stays so: one made from the change alone would count as loaded
  if (current?.list) setProject(key, { list: change(current.list), error: current.error });
  // the answer of a load in flight can predate the change
  if (loads.has(key)) void loadReports(repoRoot, projectId);
}

function withUnsaved(key: string, list: ReportList): ReportList {
  const kept = unsaved.get(key) ?? [];
  if (kept.length === 0) return list;
  const ids = new Set(kept.map((r) => r.id));
  return {
    reports: [...kept, ...list.reports.filter((r) => !ids.has(r.id))].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    ),
    // a half-written file of an unsaved report is not another report
    changed: list.changed.filter((id) => !ids.has(id)),
  };
}

// A newer load supersedes the ones in flight, so an old answer never replaces a new one.
export async function loadReports(repoRoot: string, projectId: string) {
  const key = projectKey(repoRoot, projectId);
  const load = Symbol();
  loads.set(key, load);
  try {
    const loaded = await listReports(repoRoot, projectId);
    if (loads.get(key) !== load) return;
    loads.delete(key);
    setProject(key, { list: withUnsaved(key, loaded), error: null });
  } catch (e) {
    if (loads.get(key) !== load) return;
    loads.delete(key);
    const list = projects.get(key)?.list ?? (unsaved.has(key) ? withUnsaved(key, { reports: [], changed: [] }) : null);
    setProject(key, { list, error: `Cannot load the reports: ${String(e)}` });
  }
}

// Shows the report of a finished run in every view, before the list loads again.
function addReport(repoRoot: string, report: Report) {
  const key = projectKey(repoRoot, report.projectId);
  if (report.saveError !== null) {
    unsaved.set(key, [report, ...(unsaved.get(key) ?? [])]);
  }
  changeList(repoRoot, report.projectId, ({ reports, changed }) => ({
    reports: [report, ...reports.filter((r) => r.id !== report.id)],
    changed,
  }));
  // the other reports can be outdated by now; a load in flight was already started again
  if (!loads.has(key)) void loadReports(repoRoot, report.projectId);
}

function patchReport({ repoRoot, projectId, reportId }: ReportRef, patch: Partial<Report>) {
  changeList(repoRoot, projectId, ({ reports, changed }) => ({
    reports: reports.map((r) => (r.id === reportId ? { ...r, ...patch } : r)),
    changed,
  }));
}

// The backend saved a new agent prompt for the report.
export const setCreatedPrompt = (ref: ReportRef, prompt: string) =>
  patchReport(ref, { agentPrompt: prompt, agentPromptEdited: false });

async function saveDraft(ref: ReportRef): Promise<boolean> {
  const key = draftKey(ref);
  const draft = drafts.get(key);
  if (!draft) return true;
  clearTimeout(draft.timer);
  try {
    await saveAgentPrompt(ref.repoRoot, ref.projectId, ref.reportId, draft.prompt);
  } catch (e) {
    if (drafts.get(key) === draft) {
      drafts.set(key, { ...draft, saveError: `Cannot save the prompt: ${String(e)}` });
      notifyAll();
    }
    return false;
  }
  if (drafts.get(key) === draft) drafts.delete(key);
  patchReport(ref, { agentPrompt: draft.prompt, agentPromptEdited: true });
  return true;
}

// Saves the pending edit now, after the saves already running; false when it could not be saved.
export function flushPrompt(ref: ReportRef): Promise<boolean> {
  const key = draftKey(ref);
  const next = (saves.get(key) ?? Promise.resolve(true)).then(() => saveDraft(ref));
  saves.set(key, next);
  return next;
}

// Saves every pending edit; false when one stays unsaved, also when a save does not answer in time.
export function flushPrompts(): Promise<boolean> {
  const flushed = Promise.all([...drafts.values()].map(({ ref }) => flushPrompt(ref))).then(() => drafts.size === 0);
  const timedOut = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), FLUSH_TIMEOUT_MS));
  return Promise.race([flushed, timedOut]);
}

// Keeps the edit outside the views, so no switch loses it, and saves it when the typing pauses.
export function editPrompt(ref: ReportRef, prompt: string) {
  const key = draftKey(ref);
  clearTimeout(drafts.get(key)?.timer);
  drafts.set(key, { ref, prompt, saveError: null, timer: setTimeout(() => void flushPrompt(ref), SAVE_DELAY_MS) });
  notifyAll();
}

export async function removeReport(ref: ReportRef) {
  const { repoRoot, projectId, reportId } = ref;
  // no save may run after the delete
  await flushPrompt(ref);
  const key = projectKey(repoRoot, projectId);
  const discarded = unsaved.get(key)?.some((r) => r.id === reportId) ?? false;
  try {
    await deleteReport(repoRoot, projectId, reportId);
  } catch (e) {
    // an unsaved report goes even when the store that refused its save refuses this too
    if (!discarded) throw e;
    console.error(e);
  }
  unsaved.set(key, (unsaved.get(key) ?? []).filter((r) => r.id !== reportId));
  drafts.delete(draftKey(ref));
  unread.delete(draftKey(ref));
  deleted.add(draftKey(ref));
  changeList(repoRoot, projectId, ({ reports, changed }) => ({
    reports: reports.filter((r) => r.id !== reportId),
    changed: changed.filter((id) => id !== reportId),
  }));
}

export const useReportDeleted = (repoRoot: string, projectId: string, reportId: string | undefined) =>
  useSyncExternalStore(
    subscribe,
    () => reportId !== undefined && deleted.has(draftKey({ repoRoot, projectId, reportId })),
  );

// The repo closed or moved: its lists load again when it opens. Unsaved reports and edits stay.
export function forgetReports(repoRoot: string) {
  const prefix = projectKey(repoRoot, "");
  for (const store of [projects, loads, finished, unread, durations]) {
    for (const key of [...store.keys()]) if (key.startsWith(prefix)) store.delete(key);
  }
}

export function requestReport(repoRoot: string, projectId: string, selection: ReportSelection) {
  requests.set(projectKey(repoRoot, projectId), selection);
  notifyAll();
}

export function clearReportRequest(repoRoot: string, projectId: string) {
  requests.delete(projectKey(repoRoot, projectId));
  notifyAll();
}

export const useReportRequest = (repoRoot: string, projectId: string) =>
  useSyncExternalStore(subscribe, () => requests.get(projectKey(repoRoot, projectId)));

export const usePromptDraft = (ref: ReportRef) => useSyncExternalStore(subscribe, () => drafts.get(draftKey(ref)));

// The reports of one project, shared by all its views. They load once; a view that mounts loads them
// again only after a failed load.
export function useReports(repoRoot: string, projectId: string): ProjectReports {
  const state = useSyncExternalStore(subscribe, () => projects.get(projectKey(repoRoot, projectId)) ?? NOT_LOADED);
  useEffect(() => {
    const key = projectKey(repoRoot, projectId);
    const current = projects.get(key);
    const loaded = current !== undefined && current.list !== null && current.error === null;
    if (!loaded && !loads.has(key)) void loadReports(repoRoot, projectId);
  }, [repoRoot, projectId]);
  return state;
}

export function scopedReports(list: ReportList | null, scope: ReportScope): Report[] {
  const reports = list?.reports ?? [];
  switch (scope.kind) {
    case "project":
      return reports;
    case "module":
      return reports.filter((r) => r.kind === "modules" && r.modules.some((m) => m.moduleId === scope.moduleId));
    case "flow":
      return reports.filter((r) => r.kind === "flow" && r.modules.some((m) => m.moduleId === scope.flowId));
  }
}

// The backend saves no report without findings or failed modules: a clean run, or one cancelled before them.
const isSaved = (report: Report) => report.modules.some((m) => m.status !== "nothingFound");

// The `runOperation` options of a run that returns a report.
export const REPORT_RUN = {
  summary: reportSummary,
  cancelled: (report: Report) => report.cancelled,
  failure: (report: Report) => report.modules.find((m) => m.status === "failed")?.error ?? undefined,
  reportId: (report: Report) => (isSaved(report) ? report.id : undefined),
  nothingFound: (report: Report) => !isSaved(report), // asked only of a run that was not cancelled
};

const scopeKey = (repoRoot: string, projectId: string, scope: ReportScope) => {
  const view = scope.kind === "project" ? "" : scope.kind === "module" ? scope.moduleId : scope.flowId;
  return `${projectKey(repoRoot, projectId)}\u0000${scope.kind}\u0000${view}`;
};

// Adds the report of a finished run and marks it unread. `home` is the view the run belongs to.
export function publishReport(repoRoot: string, home: ReportScope, report: Report) {
  const { projectId, id: reportId } = report;
  const key = scopeKey(repoRoot, projectId, home);
  if (!report.cancelled) durations.set(key, report.durationSecs);
  if (!isSaved(report)) return;
  finished.set(key, reportId);
  unread.add(draftKey({ repoRoot, projectId, reportId }));
  addReport(repoRoot, report);
  // addReport does not notify while the list is not loaded
  notifyAll();
}

export const lastRunSecs = (repoRoot: string, projectId: string, scope: ReportScope) =>
  durations.get(scopeKey(repoRoot, projectId, scope));

export const isReportUnread = (ref: ReportRef) => unread.has(draftKey(ref));

export const useReportUnread = (repoRoot: string, projectId: string, reportId: string | undefined) =>
  useSyncExternalStore(
    subscribe,
    () => reportId !== undefined && isReportUnread({ repoRoot, projectId, reportId }),
  );

// The task that made the report is seen with it; an agent prompt task has a result of its own.
function markRead(ref: ReportRef) {
  if (!unread.delete(draftKey(ref))) return;
  notifyAll();
  markTasksSeen(
    (t) =>
      t.repoRoot === ref.repoRoot &&
      t.projectId === ref.projectId &&
      t.reportId === ref.reportId &&
      !isAgentPromptKey(t.key),
  );
}

// The Reports tab of one view; true while it marks a new report. A finished run of the view selects its
// report unless the tab shows: the user may read or edit another one there, so the new report is only
// marked until the user opens it.
export function useNewReport({
  repoRoot,
  projectId,
  scope,
  reports,
  shown,
  visible,
  selection,
  setSelection,
}: {
  repoRoot: string;
  projectId: string;
  scope: ReportScope;
  reports: Report[];
  shown: boolean; // the view is on its Reports tab
  visible: boolean; // the shown view of its repo; CoveredContext tells if something hides the repo
  selection: ReportSelection;
  setSelection: Dispatch<SetStateAction<ReportSelection>>;
}): boolean {
  const covered = useContext(CoveredContext);
  const key = scopeKey(repoRoot, projectId, scope);
  const newId = useSyncExternalStore(subscribe, () => finished.get(key));
  const newUnread = useReportUnread(repoRoot, projectId, newId);
  // a run that finished before the view mounted selects nothing
  const taken = useRef(newId);
  useEffect(() => {
    if (taken.current === newId) return;
    taken.current = newId;
    if (newId !== undefined && !shown) setSelection({ reportId: newId, tab: "findings" });
  }, [newId, shown, setSelection]);
  const { reportId } = selection;
  // without a reportId the view shows the newest report it lists
  const showsNew = shown && (reportId ?? reports[0]?.id) === newId;
  useEffect(() => {
    if (!visible || covered || !shown) return;
    if (reportId !== undefined) markRead({ repoRoot, projectId, reportId });
    if (showsNew && newId !== undefined) markRead({ repoRoot, projectId, reportId: newId });
  }, [repoRoot, projectId, reportId, newId, newUnread, shown, showsNew, visible, covered]);
  return newUnread && !showsNew && reports.some((r) => r.id === newId);
}
