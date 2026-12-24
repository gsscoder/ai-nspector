// The marks on the icons of the right sidebar: work and news the user did not see. What counts as seen lives in
// memory only, so after a restart the restored tasks, reports, overview and changes give no mark.
import { useEffect, useRef, useState } from "react";
import type { RightPane } from "@/components/RightSidebar";
import { markTasksSeen, useOperationRunning, useTasksValue, type Task } from "@/lib/operations";
import { useNewAnalysis } from "@/lib/reports";
import type { Workspace } from "@/lib/workspaces";

export type MarkKind = "failed" | "waiting" | "running" | "new" | "changed";

export interface Mark {
  kind: MarkKind;
  label: string; // the tab name and the mark in words
}

export type SidebarMarks = Record<RightPane, Mark | undefined>;

// Strongest first.
const PRIORITY: MarkKind[] = ["failed", "waiting", "running", "new", "changed"];

const strongest = (kinds: (MarkKind | false | undefined)[]) => PRIORITY.find((kind) => kinds.includes(kind));

// For the button that stands for all tabs.
export function strongestMark(marks: SidebarMarks): Mark | undefined {
  const all = Object.values(marks);
  const kind = strongest(all.map((mark) => mark?.kind));
  return all.find((mark) => mark !== undefined && mark.kind === kind);
}

export const PANE_NAMES: Record<RightPane, string> = {
  analyses: "Analyses",
  tasks: "Tasks",
  overview: "Overview",
  changes: "Changes",
};

const markOf = (pane: RightPane, kind: MarkKind | undefined, words: Partial<Record<MarkKind, string>>) =>
  kind && { kind, label: `${PANE_NAMES[pane]}, ${words[kind]}` };

// What the user saw last of one repo; a missing entry means not known yet.
interface Seen {
  overview?: string | null; // generatedAt; null: the repo had no usable overview
  changes?: string;
}

const overviewOf = ({ overviewState }: Workspace) =>
  overviewState && (overviewState.kind === "ready" ? overviewState.info.generatedAt : null);

// Path, status and line counts of each changed file.
const changesOf = ({ git }: Workspace) => (git?.changes ? JSON.stringify(git.changes.files) : undefined);

// The first known value of a repo is the baseline; after that, only a visible pane takes a new one.
const take = <T,>(seen: T | undefined, current: T | undefined, shown: boolean) =>
  current !== undefined && (seen === undefined || shown) ? current : seen;

function useSeen(workspaces: Workspace[], activeRoot: string | null, visible: RightPane | undefined) {
  const [seen, setSeen] = useState<ReadonlyMap<string, Seen>>(new Map());
  useEffect(() => {
    setSeen((previous) => {
      let changed = previous.size !== workspaces.length;
      const next = new Map(
        workspaces.map((w) => {
          const root = w.repo.root;
          const before = previous.get(root);
          const active = root === activeRoot;
          const overview = take(before?.overview, overviewOf(w), active && visible === "overview");
          const changes = take(before?.changes, changesOf(w), active && visible === "changes");
          if (before && before.overview === overview && before.changes === changes) return [root, before];
          changed = true;
          return [root, { overview, changes }];
        }),
      );
      return changed ? next : previous;
    });
  }, [workspaces, activeRoot, visible]);
  return seen;
}

// One event marks one tab: Tasks shows all work that the Analyses and Overview tabs do not mark, and those two
// mark only the open project and repo. A visible pane gets no mark that only tells of news.
export function useSidebarMarks(
  workspaces: Workspace[],
  activeRoot: string | null,
  visible: RightPane | undefined,
): SidebarMarks {
  const active = workspaces.find((w) => w.repo.root === activeRoot);
  const root = active?.repo.root;
  const projectId = active?.projectId ?? undefined;
  const seen = useSeen(workspaces, activeRoot, visible);

  const isOpenAnalysis = (t: Task) => t.analysisId !== undefined && t.repoRoot === root && t.projectId === projectId;
  const isOpenOverview = (t: Task) => t.key === `overview:${root}`;
  const marksTasks = (t: Task) => !isOpenAnalysis(t) && !isOpenOverview(t);
  const unseen = (t: Task, state: "failed" | "done") => t.state.kind === state && !t.seen;
  // A result that its own pane shows is seen: it gives no Tasks mark after a change of the project or repo.
  // A failed task keeps its mark until the Tasks pane shows.
  const showsResult = (t: Task) =>
    t.state.kind === "done" &&
    ((visible === "analyses" && isOpenAnalysis(t)) || (visible === "overview" && isOpenOverview(t)));
  const resultShown = useTasksValue((tasks) => tasks.some((t) => !t.seen && showsResult(t)));
  useEffect(() => {
    if (resultShown) markTasksSeen(showsResult);
  });

  const analysisRunning = useTasksValue((tasks) => tasks.some((t) => t.state.kind === "running" && isOpenAnalysis(t)));
  const newAnalysis = useNewAnalysis(root ?? "", projectId ?? "");
  const failed = useTasksValue((tasks) => (visible === "tasks" ? 0 : tasks.filter((t) => unseen(t, "failed")).length));
  const waiting = useTasksValue((tasks) => tasks.some((t) => t.state.kind === "waiting"));
  const running = useTasksValue((tasks) => tasks.some((t) => t.state.kind === "running" && marksTasks(t)));
  const done = useTasksValue((tasks) => visible !== "tasks" && tasks.some((t) => unseen(t, "done") && marksTasks(t)));
  const overviewRunning = useOperationRunning(`overview:${root}`);

  const known = root === undefined ? undefined : seen.get(root);
  const overview = active && overviewOf(active);
  const newOverview =
    visible !== "overview" && typeof overview === "string" && known?.overview !== undefined && known.overview !== overview;
  const changes = active && changesOf(active);
  const changed = visible !== "changes" && known?.changes !== undefined && changes !== undefined && known.changes !== changes;

  return {
    analyses: markOf(
      "analyses",
      strongest([analysisRunning && "running", visible !== "analyses" && newAnalysis && "new"]),
      { running: "running", new: "new report" },
    ),
    tasks: markOf(
      "tasks",
      strongest([failed > 0 && "failed", waiting && "waiting", running && "running", done && "new"]),
      { failed: `${failed} failed`, waiting: "waiting for the overview", running: "running", new: "new result" },
    ),
    overview: markOf(
      "overview",
      strongest([
        active?.overviewState?.kind === "changed" && "waiting",
        overviewRunning && "running",
        newOverview && "new",
      ]),
      { waiting: "unverified or changed files", running: "in progress", new: "new overview" },
    ),
    changes: markOf("changes", strongest([changed && "changed"]), { changed: "changed" }),
  };
}

// The class of a row or card that appears in a pane already on screen.
export const FADE_IN = "animate-in fade-in motion-reduce:animate-none";

// True from the first effect of a pane on: a row that mounts then is new in it.
export function usePaneShown() {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
  }, []);
  return shown;
}
