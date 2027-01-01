import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Clock, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import LlmHint from "@/components/LlmHint";
import { CreateOverview } from "@/components/OverviewPanel";
import type { AnalysisCatalog } from "@/lib/analyses";
import { analysisKey, checkedModules, checkedPaths, runAnalysis, type AnalysisTarget } from "@/lib/analysisRun";
import { useConfirmations } from "@/lib/confirmations";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { isBusy, useOperationBusy, useOperations, type Task } from "@/lib/operations";
import { countLabel, filesLabel, openableProjects, projectLabel } from "@/lib/project";
import { cn } from "@/lib/utils";
import { moduleKey, type Workspace } from "@/lib/workspaces";
import type { AnalysisCategory, AnalysisInfo, ModulesFile, OverviewInfo, Project } from "@/types";

const SCOPE_LINE = "-mt-2 shrink-0 text-pretty px-4 pb-2 text-xs text-muted-foreground tabular-nums";

type BusyKind = Extract<Task["state"]["kind"], "running" | "waiting" | "queued">;

// The busy states of the status texts, in their order; a row shows the icon of its first one.
const BUSY_WORDS: { kind: BusyKind; words: string }[] = [
  { kind: "running", words: "running" },
  { kind: "waiting", words: "waiting for the overview" },
  { kind: "queued", words: "queued" },
];

interface Group {
  category: AnalysisCategory;
  analyses: AnalysisInfo[];
}

// What one analysis would run on.
interface RunScope {
  subject: string; // "3 modules"
  requests: number; // per analysis
}

interface RunPlan {
  target: AnalysisTarget;
  scope: RunScope;
  size: number; // modules or files a run analyzes
  line: string; // what the scope line says
}

// A run of several requests that the user must confirm first.
interface PendingRun {
  title: string;
  requests: number;
  start: () => void;
}

interface CollapseProps {
  collapsed: string[]; // category ids
  onCollapsedChange: (collapsed: string[]) => void;
}

interface PaneProps extends CollapseProps {
  overview: OverviewInfo | null | undefined;
  onCreateOverview: () => void;
}

export default function AnalysesPanel({
  workspace,
  catalog,
  ...pane
}: PaneProps & { workspace: Workspace | undefined; catalog: AnalysisCatalog }) {
  const project = workspace && openableProjects(workspace.repo.projects).find((p) => p.id === workspace.projectId);
  if (!workspace || !project) {
    const reason = workspace ? "Open a project to run an analysis." : "No repo open";
    return (
      <Launchers
        catalog={catalog}
        scopeLine={<p className={SCOPE_LINE}>{reason}</p>}
        collapsed={pane.collapsed}
        onCollapsedChange={pane.onCollapsedChange}
      />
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

function statusText(tasks: Task[]): string {
  return BUSY_WORDS.flatMap(({ kind, words }) => {
    const count = tasks.filter((t) => t.state.kind === kind).length;
    return count > 0 ? [`${count} ${words}`] : [];
  }).join(", ");
}

// The catalog keeps the analyses of one category adjacent.
function groupByCategory(analyses: AnalysisInfo[]): Group[] {
  const groups: Group[] = [];
  for (const analysis of analyses) {
    const last = groups[groups.length - 1];
    if (last?.category.id === analysis.category.id) last.analyses.push(analysis);
    else groups.push({ category: analysis.category, analyses: [analysis] });
  }
  return groups;
}

// The module view runs on its checked files, the project view on the checked modules.
function planRun(data: ModulesFile, workspace: Workspace, projectId: string): RunPlan {
  const module = data.modules.find((m) => m.id === workspace.moduleId);
  if (module) {
    const paths = [...checkedPaths(module.files, workspace.checkedFiles[moduleKey(projectId, module.id)])];
    const size = paths.length;
    const total = module.files.length;
    const share = size === total ? `all ${filesLabel(total)}` : `${size} of ${filesLabel(total)}`;
    return {
      target: {
        kind: "files",
        moduleId: module.id,
        moduleName: module.name,
        modulesGeneratedAt: data.generatedAt,
        paths,
        fileCount: total,
      },
      scope: { subject: filesLabel(size), requests: 1 },
      size,
      line: size === 0 ? "Select files to run an analysis" : `Runs on ${share}`,
    };
  }
  const checked = workspace.checkedModules[projectId] ?? new Set<string>();
  const modules = checkedModules(data.modules, checked).map(({ id, name }) => ({ id, name }));
  const size = modules.length;
  const total = countLabel(data.modules.length, "module");
  return {
    target: { kind: "modules", modules, moduleCount: data.modules.length },
    scope: { subject: countLabel(size, "module"), requests: size },
    size,
    line: `Runs on ${checked.size === 0 ? `all ${total}` : `${size} of ${total}`}`,
  };
}

// The second click of a double-click would queue a paid duplicate.
const onSingleClick = (action: () => void) => (e: MouseEvent) => {
  if (e.detail <= 1) action();
};

// So would each repeat of a held key, which clicks again.
const ignoreKeyRepeat = (e: KeyboardEvent) => {
  if (e.repeat) e.preventDefault();
};

function ProjectAnalyses({
  workspace,
  project,
  catalog,
  overview,
  onCreateOverview,
  collapsed,
  onCollapsedChange,
}: PaneProps & { workspace: Workspace; project: Project; catalog: AnalysisCatalog }) {
  const { root: repoRoot, name: repoName } = workspace.repo;
  const projectId = project.id;
  const llmBlocked = useLlmBlocked();
  const modulesBusy = useOperationBusy(`modules:${repoRoot}:${projectId}`);
  const key = analysisKey(repoRoot, projectId);
  const busyTasks = useOperations().filter((t) => t.key === key && isBusy(t));
  const data = workspace.modules[projectId];
  const [pendingRun, setPendingRun] = useState<PendingRun | null>(null);
  const { confirmations } = useConfirmations();

  const plan = data && data.modules.length > 0 ? planRun(data, workspace, projectId) : undefined;
  // stays empty while the project view loads the modules
  let scopeText = plan?.line ?? (data === undefined ? "" : "Identify the modules of this project first.");
  // the backend reads the modules from the cache
  const unsaved = data?.saveError !== undefined;
  if (unsaved) scopeText = "Modules are not saved: no analysis can run.";
  if (modulesBusy) scopeText = "Identifying modules…";

  // The runs share one key, so they queue and run in this order.
  function requestRuns(picked: AnalysisInfo[], name: string) {
    if (!plan) return;
    const { target, scope } = plan;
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
    const requests = picked.length * scope.requests;
    if (confirmations.analysisRuns && requests > 1) setPendingRun({ title: `Run ${name} on ${scope.subject}?`, requests, start });
    else start();
  }

  const runnable = plan !== undefined && plan.size > 0 && !llmBlocked && !modulesBusy && !unsaved;

  return (
    <>
      <Launchers
        catalog={catalog}
        scope={plan?.scope}
        onRun={runnable ? requestRuns : undefined}
        busyTasks={busyTasks}
        scopeLine={
          llmBlocked ? (
            <LlmHint className={SCOPE_LINE} />
          ) : (
            <p className={SCOPE_LINE} title={scopeText}>
              {scopeText}
            </p>
          )
        }
        collapsed={collapsed}
        onCollapsedChange={onCollapsedChange}
      >
        {/* keeps its line while empty, so no button moves under the pointer */}
        <p role="status" className="min-h-4 shrink-0 px-2 text-xs text-muted-foreground tabular-nums">
          {statusText(busyTasks)}
        </p>
        {overview === null && (
          <div className="px-2 pb-2">
            <CreateOverview onOpenDialog={onCreateOverview} />
          </div>
        )}
      </Launchers>
      {pendingRun && (
        <ConfirmDialog
          title={pendingRun.title}
          description={`This sends ${pendingRun.requests} requests to the LLM, one after the other. You can cancel each analysis at any time.`}
          action="Run"
          variant="default"
          confirmation="analysisRuns"
          onConfirm={pendingRun.start}
          onClose={() => setPendingRun(null)}
        />
      )}
    </>
  );
}

// The pane: its header, the scope line and one button per analysis. Without `onRun` nothing can run, and the
// buttons show disabled.
function Launchers({
  catalog,
  scope,
  onRun,
  busyTasks = [],
  scopeLine,
  collapsed,
  onCollapsedChange,
  children,
}: CollapseProps & {
  catalog: AnalysisCatalog;
  scope?: RunScope;
  onRun?: (picked: AnalysisInfo[], name: string) => void;
  busyTasks?: Task[]; // of the open project
  scopeLine: ReactNode;
  children?: ReactNode;
}) {
  const { analyses } = catalog;
  const allName = analyses.length === 1 ? "1 analysis" : `${analyses.length} analyses`;
  const runAllLabel =
    onRun && scope && analyses.length > 0
      ? `Run all: ${allName} on ${scope.subject}, ${countLabel(analyses.length * scope.requests, "request")}`
      : undefined;
  const renderAnalysis = (analysis: AnalysisInfo) => (
    <AnalysisButton
      key={analysis.id}
      analysis={analysis}
      label={
        scope
          ? `Run ${analysis.name} on ${scope.subject}, ${countLabel(scope.requests, "request")}`
          : `Run ${analysis.name}`
      }
      tasks={busyTasks.filter((t) => t.analysisId === analysis.id)}
      onRun={onRun && (() => onRun([analysis], analysis.name))}
    />
  );
  const groups = groupByCategory(analyses);

  return (
    <>
      <div className="flex h-10 shrink-0 items-center pr-2 pl-4">
        <h2 className="flex-1 text-xs font-medium text-muted-foreground">Analyses</h2>
        <Button
          variant="outline"
          size="xs"
          aria-label={runAllLabel ?? "Run all"}
          title={runAllLabel ?? "Run all"}
          disabled={runAllLabel === undefined}
          data-focus-id="analysis-run-all"
          onClick={onRun && onSingleClick(() => onRun(analyses, allName))}
          onKeyDown={ignoreKeyRepeat}
        >
          <Play />
          Run all
        </Button>
      </div>
      {catalog.error !== null && (
        <p role="alert" className="px-4 pb-2 text-sm text-destructive">
          {catalog.error}
        </p>
      )}
      {scopeLine}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
        {children}
        {groups.length >= 2 ? (
          <ul className="flex flex-col gap-1">
            {groups.map(({ category, analyses }) => {
              const open = !collapsed.includes(category.id);
              return (
                <li key={category.id}>
                  <CategoryButton
                    category={category}
                    count={analyses.length}
                    open={open}
                    onToggle={() =>
                      onCollapsedChange(open ? [...collapsed, category.id] : collapsed.filter((id) => id !== category.id))
                    }
                  />
                  {open && (
                    <ul aria-label={category.name} className="flex flex-col gap-0.5">
                      {analyses.map(renderAnalysis)}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <ul className="flex flex-col gap-0.5">{analyses.map(renderAnalysis)}</ul>
        )}
      </div>
    </>
  );
}

function CategoryButton({
  category,
  count,
  open,
  onToggle,
}: {
  category: AnalysisCategory;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring"
      aria-expanded={open}
      title={category.name}
      data-focus-id={`analysis-category:${category.id}`}
      onClick={onToggle}
    >
      <Chevron className="size-4 shrink-0" />
      <span className="flex-1 truncate">{category.name}</span>
      <span className="tabular-nums">{count}</span>
    </button>
  );
}

function RowIcon({ state }: { state: BusyKind | undefined }) {
  switch (state) {
    case "running":
      return <span aria-hidden className="spinner" />;
    case "waiting":
      return <Clock className="size-4 shrink-0 text-amber-700 dark:text-amber-300" />;
    case "queued":
      return <Clock className="size-4 shrink-0 text-muted-foreground" />;
    case undefined:
      return <Play className="size-4 shrink-0 text-muted-foreground group-enabled:group-hover:text-foreground" />;
  }
}

function AnalysisButton({
  analysis,
  label,
  tasks,
  onRun,
}: {
  analysis: AnalysisInfo;
  label: string;
  tasks: Task[]; // the busy runs of this analysis
  onRun?: () => void;
}) {
  const status = statusText(tasks);
  const busy = BUSY_WORDS.find(({ kind }) => tasks.some((t) => t.state.kind === kind))?.kind;
  return (
    <li>
      <button
        type="button"
        className={cn(
          "group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring enabled:active:translate-y-px enabled:active:bg-foreground/10 disabled:hover:bg-transparent",
          // a busy row never looks disabled
          !busy && "disabled:opacity-50",
        )}
        aria-label={status ? `${label}, ${status}` : label}
        title={analysis.description}
        disabled={onRun === undefined}
        data-focus-id={`analysis:${analysis.id}`}
        onClick={onRun && onSingleClick(onRun)}
        onKeyDown={ignoreKeyRepeat}
      >
        <RowIcon state={busy} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{analysis.name}</span>
          <span className="truncate text-xs text-muted-foreground tabular-nums">{status || `Finds ${analysis.hint}`}</span>
        </span>
      </button>
    </li>
  );
}
