import { useEffect, useState } from "react";
import {
  Ban,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Clock,
  Play,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import LlmHint from "@/components/LlmHint";
import { CreateOverview } from "@/components/OverviewPanel";
import type { AnalysisCatalog } from "@/lib/analyses";
import { lastResult, type AnalysisState } from "@/lib/analysisResult";
import { analysisKey, checkedModuleIds, checkedPaths, runAnalysis, type AnalysisTarget } from "@/lib/analysisRun";
import { useFsReload } from "@/lib/fsChanges";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { cancelOperation, isBusy, removeOperation, useOperationRunning, useOperations, type Task } from "@/lib/operations";
import { openableProjects, projectLabel } from "@/lib/project";
import {
  loadReports,
  markAnalysesSeen,
  scopedReports,
  useNewAnalysis,
  useReports,
  useReportUnread,
} from "@/lib/reports";
import { FADE_IN } from "@/lib/marks";
import { cn } from "@/lib/utils";
import { moduleKey, type UiChange, type Workspace } from "@/lib/workspaces";
import type { AnalysisCategory, AnalysisInfo, OverviewInfo, Project } from "@/types";

const AMBER = "text-amber-700 dark:text-amber-300";
const AGE_TICK_MS = 60_000;
const SCOPE_LINE = "-mt-2 shrink-0 text-pretty px-4 pb-2 text-xs text-muted-foreground tabular-nums";

const GLYPH: Record<Exclude<AnalysisState["kind"], "running">, { Icon: LucideIcon; className: string }> = {
  notRun: { Icon: CircleDashed, className: "text-muted-foreground" },
  findings: { Icon: CircleDot, className: "text-foreground" },
  nothingFound: { Icon: CircleCheck, className: "text-muted-foreground" },
  failed: { Icon: CircleAlert, className: "text-destructive" },
  cancelled: { Icon: Ban, className: "text-muted-foreground" },
  waiting: { Icon: Clock, className: AMBER },
  queued: { Icon: Clock, className: "text-muted-foreground" },
};

// What a collapsed header shows of its rows; the first match wins.
const HEADER_MARKS = [
  { kind: "running", words: "running" },
  { kind: "waiting", words: "waiting for the overview" },
  { kind: "queued", words: "queued" },
  { kind: "failed", words: "failed" },
  { kind: "findings", words: "findings" },
] as const;

interface Row {
  analysis: AnalysisInfo;
  state: AnalysisState;
  reportId: string | undefined; // of the newest report; the row marks it while unread
}

interface Group {
  category: AnalysisCategory;
  rows: Row[];
}

type RowAction = { kind: "run"; label: string; disabled: boolean; run: () => void } | { kind: "cancel"; cancel: () => void };

// A run of several requests that the user must confirm first.
interface PendingRun {
  title: string;
  requests: number;
  start: () => void;
}

interface PaneProps {
  overview: OverviewInfo | null | undefined;
  onCreateOverview: () => void;
  confirmRuns: boolean; // ask before a run of more than one request
  onConfirmRunsChange: (confirm: boolean) => Promise<void>; // rejects when the choice was not saved
  onUiChange: (change: UiChange) => void;
  collapsed: string[]; // category ids
  onCollapsedChange: (collapsed: string[]) => void;
}

export default function AnalysesPanel({
  workspace,
  catalog,
  ...pane
}: PaneProps & { workspace: Workspace | undefined; catalog: AnalysisCatalog }) {
  const project = workspace && openableProjects(workspace.repo.projects).find((p) => p.id === workspace.projectId);
  if (!workspace || !project) {
    return (
      <>
        <PaneHeader catalogError={catalog.error} />
        <p className="px-4 text-sm text-muted-foreground">
          {workspace ? "Open a project to run an analysis." : "No repo open"}
        </p>
      </>
    );
  }
  return (
    <ProjectAnalyses
      key={`${workspace.repo.root}:${project.id}`}
      workspace={workspace}
      project={project}
      catalog={catalog}
      {...pane}
    />
  );
}

// `runAll` is absent while nothing can run; its button then shows disabled.
function PaneHeader({
  catalogError,
  runAll,
}: {
  catalogError: string | null;
  runAll?: { label: string; start: () => void };
}) {
  return (
    <>
      <div className="flex h-10 shrink-0 items-center pr-2 pl-4">
        <h2 className="flex-1 text-xs font-medium text-muted-foreground">Analyses</h2>
        <Button
          variant="outline"
          size="xs"
          aria-label={runAll?.label ?? "Run all"}
          title={runAll?.label ?? "Run all"}
          disabled={runAll === undefined}
          data-focus-id="analysis-run-all"
          onClick={runAll?.start}
        >
          <Play />
          Run all
        </Button>
      </div>
      {catalogError !== null && (
        <p role="alert" className="px-4 pb-2 text-sm text-destructive">
          {catalogError}
        </p>
      )}
    </>
  );
}

function busyState(task: Task): AnalysisState {
  if (task.state.kind === "waiting") return { kind: "waiting", text: "Waits for the overview", outdated: false };
  if (task.state.kind === "queued") return { kind: "queued", text: "Queued", outdated: false };
  const { analysis, stage } = task;
  const text = analysis ? `${analysis.index} of ${analysis.total}: ${analysis.moduleName}` : stage;
  return { kind: "running", text, outdated: false };
}

// The catalog keeps the analyses of one category adjacent.
function groupByCategory(rows: Row[]): Group[] {
  const groups: Group[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last?.category.id === row.analysis.category.id) last.rows.push(row);
    else groups.push({ category: row.analysis.category, rows: [row] });
  }
  return groups;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function ProjectAnalyses({
  workspace,
  project,
  catalog,
  overview,
  onCreateOverview,
  confirmRuns,
  onConfirmRunsChange,
  onUiChange,
  collapsed,
  onCollapsedChange,
}: PaneProps & { workspace: Workspace; project: Project; catalog: AnalysisCatalog }) {
  const { analyses } = catalog;
  const { root: repoRoot, name: repoName, commit } = workspace.repo;
  const projectId = project.id;
  const reload = useFsReload(workspace.fs, project.root, true);
  // Before useReports, which then does not start a second load.
  useEffect(() => {
    void loadReports(repoRoot, projectId);
  }, [repoRoot, projectId, commit, reload]);
  const { list, error: reportsError } = useReports(repoRoot, projectId);
  // the pane shows, so its tab mark goes; the rows keep their own marks
  const newReport = useNewAnalysis(repoRoot, projectId);
  useEffect(() => {
    if (newReport) markAnalysesSeen(repoRoot, projectId);
  }, [newReport, repoRoot, projectId]);
  const llmBlocked = useLlmBlocked();
  const modulesRunning = useOperationRunning(`modules:${repoRoot}:${projectId}`);
  const key = analysisKey(repoRoot, projectId);
  const busyTasks = useOperations().filter((t) => t.key === key && isBusy(t));
  const data = workspace.modules[projectId];
  const [pendingRun, setPendingRun] = useState<PendingRun | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // of the result ages
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  if (!modulesRunning) {
    // the project view still loads them
    if (data === undefined) return <PaneHeader catalogError={catalog.error} />;
    if (data === null || data.modules.length === 0) {
      return (
        <>
          <PaneHeader catalogError={catalog.error} />
          <p className="px-4 text-sm text-muted-foreground">Identify the modules of this project first.</p>
        </>
      );
    }
  }

  const module = data?.modules.find((m) => m.id === workspace.moduleId);
  let target: AnalysisTarget | undefined;
  let size = 0; // modules or files a run analyzes
  let scopeText = "";
  let runSubject = "";
  let requestsPerAnalysis = 0;
  if (data && module) {
    const paths = [...checkedPaths(module.files, workspace.checkedFiles[moduleKey(projectId, module.id)])];
    size = paths.length;
    target = { kind: "files", moduleId: module.id, moduleName: module.name, modulesGeneratedAt: data.generatedAt, paths };
    const total = module.files.length;
    scopeText =
      size === 0
        ? "Select files to run an analysis"
        : `Runs on ${size === total ? `all ${count(total, "file")}` : `${size} of ${count(total, "file")}`}`;
    runSubject = count(size, "file");
    requestsPerAnalysis = 1;
  } else if (data) {
    const checked = workspace.checkedModules[projectId] ?? new Set<string>();
    const moduleIds = checkedModuleIds(data.modules, checked);
    size = moduleIds.length;
    target = { kind: "modules", moduleIds };
    const total = count(data.modules.length, "module");
    scopeText = `Runs on ${checked.size === 0 ? `all ${total}` : `${size} of ${total}`}`;
    runSubject = count(size, "module");
    requestsPerAnalysis = size;
  }
  if (module && busyTasks.some((t) => t.moduleId !== module.id)) scopeText = "Another analysis of this project is busy";
  if (modulesRunning) scopeText = "Identifying modules…";

  const scoped = scopedReports(list, module ? { kind: "module", moduleId: module.id } : { kind: "project" }).filter(
    // a report older than the modules describes other modules
    (r) => r.kind === "modules" && (!data || Date.parse(r.createdAt) > Date.parse(data.generatedAt)),
  );
  const rows: Row[] = analyses.map((analysis) => {
    const own = scoped.filter((r) => r.analysis === analysis.id);
    const task = busyTasks.find((t) => t.analysisId === analysis.id);
    return {
      analysis,
      reportId: own[0]?.id,
      state: task ? busyState(task) : lastResult(own, module?.id, analysis.hint, now),
    };
  });
  const selectedId = workspace.selectedAnalyses[projectId];

  const runnable = target !== undefined && size > 0 && !llmBlocked && !modulesRunning && busyTasks.length === 0;

  // The runs share one key, so they queue and run in this order.
  function requestRuns(picked: AnalysisInfo[], subject: string) {
    if (!target) return;
    const shared = {
      repoRoot,
      repoName,
      projectId,
      projectName: projectLabel(project),
      target,
      overview,
      onCreateOverview,
    };
    const start = () => {
      for (const analysis of picked) void runAnalysis({ ...shared, analysis });
    };
    const requests = picked.length * requestsPerAnalysis;
    if (confirmRuns && requests > 1) setPendingRun({ title: `Run ${subject} on ${runSubject}?`, requests, start });
    else start();
  }

  function actionOf(analysis: AnalysisInfo): RowAction {
    const task = busyTasks.find((t) => t.analysisId === analysis.id);
    if (task) {
      const cancel = task.state.kind === "running" ? cancelOperation : removeOperation;
      return { kind: "cancel", cancel: () => cancel(task.id) };
    }
    return {
      kind: "run",
      label: target ? `Run ${analysis.name} on ${runSubject}, ${count(requestsPerAnalysis, "request")}` : `Run ${analysis.name}`,
      disabled: !runnable,
      run: () => requestRuns([analysis], analysis.name),
    };
  }

  function stopAsking() {
    setSaveError(null);
    onConfirmRunsChange(false).catch((e: unknown) => setSaveError(`The choice was not saved. ${String(e)}`));
  }

  const renderRow = ({ analysis, state, reportId }: Row) => (
    <AnalysisRow
      key={analysis.id}
      repoRoot={repoRoot}
      projectId={projectId}
      reportId={reportId}
      analysis={analysis}
      state={state}
      selected={analysis.id === selectedId}
      action={actionOf(analysis)}
      onSelect={() =>
        onUiChange({ kind: "analysis", projectId, analysisId: analysis.id === selectedId ? null : analysis.id })
      }
    />
  );
  const groups = groupByCategory(rows);
  const allSubject = analyses.length === 1 ? "1 analysis" : `${analyses.length} analyses`;
  const runAll =
    runnable && analyses.length > 0
      ? {
          label: `Run all: ${allSubject} on ${runSubject}, ${count(analyses.length * requestsPerAnalysis, "request")}`,
          start: () => requestRuns(analyses, allSubject),
        }
      : undefined;
  const headed = groups.length >= 2 && groups.some((g) => g.rows.length >= 2);

  return (
    <>
      <PaneHeader catalogError={catalog.error} runAll={runAll} />
      {llmBlocked ? (
        <LlmHint className={SCOPE_LINE} />
      ) : (
        <p className={SCOPE_LINE} title={scopeText}>
          {scopeText}
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
        {reportsError !== null && (
          <p role="alert" className="px-2 text-sm text-destructive">
            {reportsError}
          </p>
        )}
        {saveError !== null && (
          <p role="alert" className="px-2 text-sm text-destructive">
            {saveError}
          </p>
        )}
        {overview === null && (
          <div className="px-2 pb-2">
            <CreateOverview onOpenDialog={onCreateOverview} />
          </div>
        )}
        {headed ? (
          <ul className="flex flex-col gap-1">
            {groups.map(({ category, rows }) => {
              const open = !collapsed.includes(category.id);
              return (
                <li key={category.id}>
                  <CategoryButton
                    category={category}
                    rows={rows}
                    open={open}
                    holdsSelected={rows.some((r) => r.analysis.id === selectedId)}
                    onToggle={() =>
                      onCollapsedChange(open ? [...collapsed, category.id] : collapsed.filter((id) => id !== category.id))
                    }
                  />
                  {open && (
                    <ul aria-label={category.name} className="flex flex-col gap-0.5">
                      {rows.map(renderRow)}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <ul className="flex flex-col gap-0.5">{rows.map(renderRow)}</ul>
        )}
      </div>
      {pendingRun && <ConfirmRunDialog run={pendingRun} onStopAsking={stopAsking} onClose={() => setPendingRun(null)} />}
    </>
  );
}

function ConfirmRunDialog({
  run,
  onStopAsking,
  onClose,
}: {
  run: PendingRun;
  onStopAsking: () => void;
  onClose: () => void;
}) {
  const [stopAsking, setStopAsking] = useState(false);
  return (
    <ConfirmDialog
      title={run.title}
      description={`This sends ${run.requests} requests to the LLM, one after the other. You can cancel each analysis at any time.`}
      action="Run"
      variant="default"
      onConfirm={() => {
        if (stopAsking) onStopAsking();
        run.start();
      }}
      onClose={onClose}
    >
      <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="accent-primary"
          checked={stopAsking}
          onChange={(e) => setStopAsking(e.target.checked)}
        />
        Do not ask again
        <span className="text-xs text-muted-foreground">(change it in Settings)</span>
      </label>
    </ConfirmDialog>
  );
}

function CategoryButton({
  category,
  rows,
  open,
  holdsSelected,
  onToggle,
}: {
  category: AnalysisCategory;
  rows: Row[];
  open: boolean;
  holdsSelected: boolean;
  onToggle: () => void;
}) {
  const mark = open ? undefined : HEADER_MARKS.find(({ kind }) => rows.some((r) => r.state.kind === kind));
  const outdated = !open && rows.some((r) => r.state.outdated);
  const status = [mark?.words, outdated ? "outdated" : undefined].filter((word) => word !== undefined).join(", ");
  const Chevron = open ? ChevronDown : ChevronRight;
  const glyph = mark && mark.kind !== "running" ? GLYPH[mark.kind] : undefined;
  return (
    <button
      type="button"
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring",
        !open && holdsSelected && "bg-foreground/10 text-foreground hover:bg-foreground/10",
      )}
      aria-expanded={open}
      title={status === "" ? category.name : `${category.name}: ${status}`}
      data-focus-id={`analysis-category:${category.id}`}
      onClick={onToggle}
    >
      <Chevron className="size-4 shrink-0" />
      <span className="flex-1 truncate">{category.name}</span>
      {status !== "" && <span className="sr-only">{status}</span>}
      {glyph && <glyph.Icon className={cn("size-3.5 shrink-0", glyph.className)} />}
      {mark?.kind === "running" ? (
        <span aria-hidden className="spinner size-3.5" />
      ) : (
        <span className="tabular-nums">{rows.length}</span>
      )}
    </button>
  );
}

function StateGlyph({ state: { kind, outdated } }: { state: AnalysisState }) {
  if (kind === "running") return <span aria-hidden className="spinner size-4 shrink-0" />;
  const { Icon, className } = GLYPH[kind];
  return <Icon className={cn("size-4 shrink-0", outdated ? AMBER : className)} />;
}

function AnalysisRow({
  repoRoot,
  projectId,
  reportId,
  analysis,
  state,
  selected,
  action,
  onSelect,
}: {
  repoRoot: string;
  projectId: string;
  reportId: string | undefined;
  analysis: AnalysisInfo;
  state: AnalysisState;
  selected: boolean;
  action: RowAction;
  onSelect: () => void;
}) {
  // after "Outdated" the result continues the sentence
  const rest = state.outdated ? ` · ${state.text.charAt(0).toLowerCase()}${state.text.slice(1)}` : state.text;
  const label = action.kind === "run" ? action.label : "Cancel";
  const unread = useReportUnread(repoRoot, projectId, reportId);
  return (
    <li className={cn("flex items-center gap-1 rounded-md pr-1 transition-colors", selected ? "bg-foreground/10" : "hover:bg-foreground/5")}>
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
        aria-current={selected || undefined}
        title={`${analysis.name}: ${state.outdated ? "Outdated" : ""}${rest}\n${analysis.description}`}
        data-focus-id={`analysis:${analysis.id}`}
        onClick={onSelect}
      >
        <StateGlyph state={state} />
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium">{analysis.name}</span>
            {unread && (
              <>
                <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full bg-primary", FADE_IN)} />
                <span className="sr-only">new report</span>
              </>
            )}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {state.outdated && <span className={cn("font-medium", AMBER)}>Outdated</span>}
            {rest}
          </span>
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:border-transparent focus-visible:ring-1 focus-visible:ring-ring dark:hover:bg-foreground/10"
        aria-label={label}
        title={label}
        disabled={action.kind === "run" && action.disabled}
        data-focus-id={`analysis-run:${analysis.id}`}
        onClick={(e) => {
          // the second click of a double-click would cancel the run the first one started
          if (e.detail > 1) return;
          if (action.kind === "run") action.run();
          else action.cancel();
        }}
      >
        {action.kind === "run" ? <Play /> : <X />}
      </Button>
    </li>
  );
}
