import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { Boxes, FileText, LayoutGrid, Network, Sparkles, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import AnalysisFilterButton from "@/components/AnalysisFilterButton";
import AnalyzeButton from "@/components/AnalyzeButton";
import FlowsView from "@/components/FlowsView";
import LlmHint from "@/components/LlmHint";
import { ModuleCardGrid, type ModuleSelection } from "@/components/ModuleCard";
import ModuleGraph from "@/components/ModuleGraph";
import ReportsView, { ReportsTabLabel } from "@/components/ReportsView";
import { generateFlows, generateModules, loadFlows, loadModules } from "@/api";
import { AnalysisCatalogContext } from "@/lib/analyses";
import { moduleResults, type ModuleResult } from "@/lib/analysisResult";
import { analysisKey, checkedModuleIds } from "@/lib/analysisRun";
import { changedPerModule } from "@/lib/changes";
import { useFsReload, type FsChanges } from "@/lib/fsChanges";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { useOverviewGate } from "@/lib/overviewGate";
import { runOperation, useOperationBusy, useOperationRunning } from "@/lib/operations";
import { countLabel, fileCount, projectLabel } from "@/lib/project";
import {
  clearReportRequest,
  filterReports,
  filterSelection,
  loadReports,
  useNewReport,
  useReportRequest,
  useReports,
  type ReportSelection,
} from "@/lib/reports";
import type {
  ChangedFile,
  FlowsFile,
  ModulesFile,
  Project,
  ProjectTab,
} from "@/types";

const VIEWS: { value: ProjectTab; label: string; Icon: typeof Network }[] = [
  { value: "modules", label: "Modules", Icon: LayoutGrid },
  { value: "graph", label: "Graph", Icon: Network },
  { value: "flows", label: "Flows", Icon: Workflow },
  { value: "reports", label: "Reports", Icon: FileText },
];

export default function ProjectView({
  repoRoot,
  commit,
  changes,
  repoName,
  project,
  active,
  onOpenModule,
  data,
  setData,
  view,
  onViewChange,
  flowId,
  onFlowChange,
  checked,
  onCheck,
  analysisFilter,
  onClearFilter,
  fs,
}: {
  repoRoot: string;
  commit: string | null; // a new commit loads modules, flows and reports again
  changes: Map<string, ChangedFile>; // by path; empty without git or changes
  repoName: string;
  project: Project;
  active: boolean;
  onOpenModule: (id: string) => void;
  data: ModulesFile | null;
  setData: (projectId: string, d: ModulesFile | null) => void;
  view: ProjectTab;
  onViewChange: (next: (current: ProjectTab) => ProjectTab) => void;
  flowId: string | undefined; // unknown ids select the first flow
  onFlowChange: (flowId: string) => void;
  checked: Set<string>; // modules to analyze; none checked means all
  onCheck: (moduleIds: Set<string>) => void;
  analysisFilter: string | undefined; // limits the badges and the reports to this analysis
  onClearFilter: () => void;
  fs: FsChanges; // a change under the project root loads modules and flows again while the project is active
}) {
  const [modulesError, setModulesError] = useState<string | null>(null);
  const [modulesLoading, setModulesLoading] = useState(true);
  const [flowsError, setFlowsError] = useState<string | null>(null);
  const [flows, setFlows] = useState<FlowsFile | null | undefined>(undefined);
  const { analyses, error: analysesError } = useContext(AnalysisCatalogContext);
  const [reportSelection, setReportSelection] = useState<ReportSelection>({ tab: "findings" });
  const reportTab = useRef<HTMLButtonElement>(null);
  const viewGroup = useRef<HTMLDivElement>(null);
  // Only reads stored results: a file change never starts an LLM call.
  const reload = useFsReload(fs, project.root, active);
  // Changes with the commit and with the files on disk.
  const version = `${commit}:${reload}`;
  // The version of the loaded flows, so a flows value that predates a switch loads again.
  const flowsVersion = useRef<string | undefined>(undefined);
  const llmBlocked = useLlmBlocked();
  const onCreateOverview = useOverviewGate();
  const modulesRunning = useOperationRunning(`modules:${repoRoot}:${project.id}`);
  const flowsRunning = useOperationRunning(`flows:${repoRoot}:${project.id}`);
  const modulesBusy = useOperationBusy(`modules:${repoRoot}:${project.id}`);
  const flowsBusy = useOperationBusy(`flows:${repoRoot}:${project.id}`);
  const analysisBusy = useOperationBusy(analysisKey(repoRoot, project.id));
  const { list } = useReports(repoRoot, project.id);
  const reports = filterReports(list, analysisFilter)?.reports ?? [];
  const selectedReport = filterSelection(list, analysisFilter, reportSelection);
  const request = useReportRequest(repoRoot, project.id);
  const unread = useNewReport({
    repoRoot,
    projectId: project.id,
    scope: { kind: "project" },
    reports,
    shown: view === "reports",
    visible: active,
    selection: selectedReport,
    setSelection: setReportSelection,
  });
  const onFlows = view === "flows";
  const showView = (value: ProjectTab) => onViewChange(() => value);

  // Module tasks open in their module view; one without a loaded module opens here.
  useEffect(() => {
    if (!request) return;
    if (request.moduleId !== undefined && (modulesLoading || data?.modules.some((m) => m.id === request.moduleId))) return;
    // the filter must not hide the requested report
    const requested = list?.reports.find((r) => r.id === request.reportId);
    if (analysisFilter !== undefined && requested?.analysis !== analysisFilter) onClearFilter();
    setReportSelection(request);
    onViewChange(() => "reports");
    clearReportRequest(repoRoot, project.id);
  }, [request, modulesLoading, data, list, analysisFilter, onClearFilter, onViewChange, repoRoot, project.id]);

  const modulesLoadFailed = useEffectEvent((error: unknown) => {
    setModulesError(String(error));
    // drops a module id that waits for this load; loaded or generated modules stay
    if (data === null) setData(project.id, null);
  });

  useEffect(() => {
    let stale = false;
    setModulesError(null);
    loadModules(repoRoot, project.id)
      .then((d) => !stale && setData(project.id, d))
      .catch((e) => !stale && modulesLoadFailed(e))
      .finally(() => !stale && setModulesLoading(false));
    return () => {
      stale = true;
    };
  }, [repoRoot, project.id, version, setData]);

  useEffect(() => {
    if (!onFlows || (flows !== undefined && flowsVersion.current === version)) return;
    let stale = false;
    setFlowsError(null);
    loadFlows(repoRoot, project.id)
      .then((f) => {
        if (stale) return;
        flowsVersion.current = version;
        setFlows(f);
      })
      .catch((e) => !stale && setFlowsError(String(e)));
    return () => {
      stale = true;
    };
  }, [repoRoot, project.id, version, onFlows, flows]);

  // The reports list loads itself on the first read; a switch of the commit or a file change loads it again.
  const reportsVersion = useRef(version);
  useEffect(() => {
    if (reportsVersion.current === version) return;
    reportsVersion.current = version;
    void loadReports(repoRoot, project.id);
  }, [repoRoot, project.id, version]);

  const running = onFlows ? flowsRunning : modulesRunning;
  const shownError = onFlows ? flowsError : (modulesError ?? analysesError);
  const shown = onFlows ? flows : data; // result of the active tab
  const modules = data?.modules ?? [];
  const changedModules = changedPerModule(changes, modules);
  const results = data ? moduleResults(reports, data.generatedAt) : new Map<string, ModuleResult>();
  const statuses = new Map([...results].map(([moduleId, result]) => [moduleId, result.status]));

  const requested = checkedModuleIds(modules, checked).length;

  function toggle(id: string) {
    const next = new Set(checked);
    if (!next.delete(id)) next.add(id);
    onCheck(next);
  }

  function openReport(moduleId: string) {
    setReportSelection({ reportId: results.get(moduleId)?.reportId, moduleId, tab: "findings" });
    showView("reports");
    reportTab.current?.focus(); // the card unmounts
  }

  function clearFilter() {
    onClearFilter();
    // the button unmounts
    viewGroup.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }

  async function identifyModules() {
    setModulesError(null);
    const identified = await runOperation(
      {
        title: `Identifying modules in ${projectLabel(project)}`,
        repoRoot,
        repoName,
        key: `modules:${repoRoot}:${project.id}`,
        projectId: project.id,
        onOpen: () => onViewChange((current) => (current === "graph" ? current : "modules")),
        kind: "modules",
        lastDurationSecs: data?.durationSecs,
      },
      (opId) => generateModules(repoRoot, project.id, opId),
      { onCreateOverview },
    );
    if (identified) setData(project.id, identified);
  }

  async function identifyFlows() {
    setFlowsError(null);
    const identified = await runOperation(
      {
        title: `Identifying LLM flows in ${projectLabel(project)}`,
        repoRoot,
        repoName,
        key: `flows:${repoRoot}:${project.id}`,
        projectId: project.id,
        onOpen: () => showView("flows"),
        lastDurationSecs: flows?.durationSecs,
      },
      (opId) => generateFlows(repoRoot, project.id, opId),
      { onCreateOverview },
    );
    if (identified) {
      flowsVersion.current = version;
      setFlows(identified);
    }
  }

  const identifyButton = (
    <Button
      variant={shown ? "outline" : "default"}
      disabled={llmBlocked || (onFlows ? flowsBusy : modulesBusy || analysisBusy)}
      onClick={onFlows ? identifyFlows : identifyModules}
    >
      {running ? <span className="spinner size-3.5" /> : <Sparkles />}
      {running ? "Running" : shown ? "Identify again" : onFlows ? "Identify LLM flows" : "Identify modules"}
    </Button>
  );

  const selection: ModuleSelection | null = data && {
    modules: data.modules,
    checked,
    disabled: analysisBusy,
    statuses,
    changed: changedModules,
    onOpenModule,
    onCheck: toggle,
    onOpenReport: openReport,
  };

  return (
    <section className="@container flex flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 grow basis-64">
          <h2 className="text-xl leading-snug font-semibold tracking-tight">{projectLabel(project)}</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {fileCount(project)}
            {data && ` · ${countLabel(data.modules.length, "module")}`}
            {shown?.outdated && !running && (
              <>
                {" · "}
                <span
                  className="text-amber-700 dark:text-amber-300"
                  title={new Date(shown.generatedAt).toLocaleString()}
                >
                  Outdated: repo changed since {new Date(shown.generatedAt).toLocaleDateString()}
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!running && <LlmHint />}
          {identifyButton}
          {modules.length > 0 && (
            <AnalyzeButton label={`Analyze ${countLabel(requested, "module")}`} />
          )}
        </div>
      </div>
      {shownError && (
        <p role="alert" className="text-sm text-destructive">
          {shownError}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          ref={viewGroup}
          role="group"
          aria-label="Project view"
          className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5"
        >
          {VIEWS.map(({ value, label, Icon }) => (
            <Button
              key={value}
              ref={value === "reports" ? reportTab : undefined}
              type="button"
              size="sm"
              variant={view === value ? "secondary" : "ghost"}
              className={view === value ? "" : "text-muted-foreground"}
              aria-pressed={view === value}
              data-focus-id={`tab:${value}`}
              onClick={() => showView(value)}
            >
              <Icon />
              {value === "reports" ? <ReportsTabLabel count={reports.length} unread={unread} /> : label}
            </Button>
          ))}
        </div>
        {analysisFilter !== undefined && !onFlows && (
          <AnalysisFilterButton analysisId={analysisFilter} onClear={clearFilter} />
        )}
        {data && (view === "modules" || view === "graph") && (
          <div className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground">
              {checked.size} of {data.modules.length} selected
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={analysisBusy}
              onClick={() => onCheck(new Set(data.modules.map((m) => m.id)))}
            >
              All
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={analysisBusy}
              onClick={() => onCheck(new Set())}
            >
              None
            </Button>
          </div>
        )}
      </div>
      {(view === "modules" || view === "graph") && !data && !running && !shownError && (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center">
          <Boxes className="size-6 text-muted-foreground/60" />
          <p className="text-sm text-muted-foreground">No modules yet. Identify them to see how this project is organized.</p>
        </div>
      )}
      {view === "graph" && active && selection && (
        <ModuleGraph repoRoot={repoRoot} projectId={project.id} {...selection} />
      )}
      {view === "modules" && selection && (
        <div className="relative min-h-96 flex-1">
          <ModuleCardGrid {...selection} className="absolute -inset-1 content-start overflow-y-auto p-1" />
        </div>
      )}
      {onFlows && flows === null && !running && !shownError && (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center">
          <Workflow className="size-6 text-muted-foreground/60" />
          <p className="text-sm text-muted-foreground">No LLM flows identified yet.</p>
        </div>
      )}
      {onFlows && flows?.flows.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center">
          <Workflow className="size-6 text-muted-foreground/60" />
          {flows.candidates.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No LLM calls found. Searched {fileCount(project)} for LLM SDKs, endpoints and prompt files.
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                No LLM flow identified in {countLabel(flows.candidates.length, "candidate file")}.
              </p>
              <ul className="flex max-w-full flex-col gap-0.5">
                {flows.candidates.map((path) => (
                  <li key={path} className="truncate font-mono text-xs text-muted-foreground" title={path}>
                    {path}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {flows && flows.flows.length > 0 && (
        <div hidden={!onFlows}>
          <FlowsView
            key={flows.generatedAt}
            repoRoot={repoRoot}
            commit={commit}
            repoName={repoName}
            projectId={project.id}
            projectName={projectLabel(project)}
            flows={flows}
            selectedId={flowId}
            onSelect={onFlowChange}
            onShowFlows={() => showView("flows")}
            visible={active && onFlows}
            fs={fs}
          />
        </div>
      )}
      {view === "reports" && active && (
        <div className="relative min-h-96 flex-1">
          <div className="absolute inset-0 flex flex-col">
            <ReportsView
              repoRoot={repoRoot}
              repoName={repoName}
              projectId={project.id}
              projectName={projectLabel(project)}
              scope={{ kind: "project" }}
              analyses={analyses}
              analysisFilter={analysisFilter}
              selection={selectedReport}
              onSelect={setReportSelection}
            />
          </div>
        </div>
      )}
    </section>
  );
}
