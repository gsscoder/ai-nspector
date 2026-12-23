import { useEffect, useRef, useState } from "react";
import { Boxes, FileText, LayoutGrid, Network, Sparkles, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import AnalyzeMenu from "@/components/AnalyzeMenu";
import FlowsView from "@/components/FlowsView";
import LlmHint from "@/components/LlmHint";
import { ModuleCardGrid, type ModuleSelection } from "@/components/ModuleCard";
import ModuleGraph from "@/components/ModuleGraph";
import ReportsView, { ReportsTabLabel } from "@/components/ReportsView";
import {
  generateFlows,
  generateModules,
  listAnalyses,
  loadFlows,
  loadModules,
  startProjectAnalysis,
} from "@/api";
import { changedPerModule } from "@/lib/changes";
import { useFsReload, type FsChanges } from "@/lib/fsChanges";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { runOperation, useOperationBusy, useOperationRunning } from "@/lib/operations";
import { projectLabel } from "@/lib/project";
import {
  clearReportRequest,
  loadReports,
  REPORT_RUN,
  useNewReport,
  useReportRequest,
  useReports,
  type ReportSelection,
} from "@/lib/reports";
import type {
  AnalysisInfo,
  ChangedFile,
  FlowsFile,
  ModuleReport,
  ModulesFile,
  OverviewInfo,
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
  overview,
  onCreateOverview,
  onOpenModule,
  data,
  setData,
  view,
  onViewChange,
  flowId,
  onFlowChange,
  fs,
}: {
  repoRoot: string;
  commit: string | null; // a new commit loads modules, flows and reports again
  changes: Map<string, ChangedFile>; // by path; empty without git or changes
  repoName: string;
  project: Project;
  active: boolean;
  overview: OverviewInfo | null | undefined;
  onCreateOverview: () => void;
  onOpenModule: (id: string) => void;
  data: ModulesFile | null;
  setData: (projectId: string, d: ModulesFile | null) => void;
  view: ProjectTab;
  onViewChange: (next: (current: ProjectTab) => ProjectTab) => void;
  flowId: string | undefined; // unknown ids select the first flow
  onFlowChange: (flowId: string) => void;
  fs: FsChanges; // a change under the project root loads modules and flows again while the project is active
}) {
  const [modulesError, setModulesError] = useState<string | null>(null);
  const [modulesLoading, setModulesLoading] = useState(true);
  const [flowsError, setFlowsError] = useState<string | null>(null);
  const [flows, setFlows] = useState<FlowsFile | null | undefined>(undefined);
  const [analyses, setAnalyses] = useState<AnalysisInfo[]>([]);
  // Modules to analyze; none checked means all.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reportSelection, setReportSelection] = useState<ReportSelection>({ tab: "findings" });
  // The last run that was not cancelled; a cancelled run replaces the report but not this.
  const [lastRun, setLastRun] = useState<{ requested: number; durationSecs: number } | null>(null);
  const reportTab = useRef<HTMLButtonElement>(null);
  // Only reads stored results: a file change never starts an LLM call.
  const reload = useFsReload(fs, project.root, active);
  // Changes with the commit and with the files on disk.
  const version = `${commit}:${reload}`;
  // The version of the loaded flows, so a flows value that predates a switch loads again.
  const flowsVersion = useRef<string | undefined>(undefined);
  const llmBlocked = useLlmBlocked();
  const modulesRunning = useOperationRunning(`modules:${repoRoot}:${project.id}`);
  const flowsRunning = useOperationRunning(`flows:${repoRoot}:${project.id}`);
  const analysisBusy = useOperationBusy(`analysis:${repoRoot}:${project.id}`);
  const reports = useReports(repoRoot, project.id).list?.reports ?? [];
  const request = useReportRequest(repoRoot, project.id);
  const [unread, takeReport] = useNewReport(repoRoot, reports, view === "reports", reportSelection, setReportSelection);
  const onFlows = view === "flows";
  const showView = (value: ProjectTab) => onViewChange(() => value);

  // Module tasks open in their module view; one without a loaded module opens here.
  useEffect(() => {
    if (!request) return;
    if (request.moduleId !== undefined && (modulesLoading || data?.modules.some((m) => m.id === request.moduleId))) return;
    setReportSelection(request);
    onViewChange(() => "reports");
    clearReportRequest(repoRoot, project.id);
  }, [request, modulesLoading, data, onViewChange, repoRoot, project.id]);

  useEffect(() => {
    let stale = false;
    setModulesError(null);
    // a failed reload keeps the modules of the load before
    const firstLoad = data === null;
    loadModules(repoRoot, project.id)
      .then((d) => !stale && setData(project.id, d))
      .catch((e) => {
        if (stale) return;
        setModulesError(String(e));
        if (firstLoad) setData(project.id, null); // drops a module id that waits for this load
      })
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

  useEffect(() => {
    let stale = false;
    listAnalyses()
      .then((list) => !stale && setAnalyses(list))
      .catch((e) => !stale && setModulesError(String(e)));
    return () => {
      stale = true;
    };
  }, []);

  const analysisName = (id: string) => analyses.find((a) => a.id === id)?.name ?? id;
  const running = onFlows ? flowsRunning : modulesRunning;
  const shownError = onFlows ? flowsError : modulesError;
  const shown = onFlows ? flows : data; // result of the active tab
  const modules = data?.modules ?? [];
  const changedModules = changedPerModule(changes, modules);
  const requested = selected.size > 0 ? selected.size : modules.length;
  const statuses = new Map<string, ModuleReport["status"]>();
  const reportIds = new Map<string, string>(); // the report behind each status
  // Per module, from the newest report that includes it and is newer than the modules.
  for (const report of reports) {
    if (!data || report.kind !== "modules" || Date.parse(report.createdAt) <= Date.parse(data.generatedAt)) continue;
    for (const m of report.modules) {
      if (statuses.has(m.moduleId)) continue;
      statuses.set(m.moduleId, m.status);
      reportIds.set(m.moduleId, report.id);
    }
  }

  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  }

  function openReport(moduleId: string) {
    setReportSelection({ reportId: reportIds.get(moduleId), moduleId, tab: "findings" });
    showView("reports");
    reportTab.current?.focus(); // the card unmounts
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
    );
    if (identified) {
      setData(project.id, identified);
      setSelected(new Set());
    }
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
    );
    if (identified) {
      flowsVersion.current = version;
      setFlows(identified);
    }
  }

  async function run(analysisId: string) {
    if (!data) return;
    const ids = selected.size > 0 ? data.modules.filter((m) => selected.has(m.id)).map((m) => m.id) : data.modules.map((m) => m.id);
    const report = await runOperation(
      {
        title: `${analysisName(analysisId)} analysis of ${ids.length} ${ids.length === 1 ? "module" : "modules"} in ${projectLabel(project)}`,
        repoRoot,
        repoName,
        key: `analysis:${repoRoot}:${project.id}`,
        projectId: project.id,
        kind: "findings",
        lastDurationSecs: lastRun?.requested === ids.length ? lastRun.durationSecs : undefined,
      },
      (opId) => startProjectAnalysis(repoRoot, project.id, analysisId, ids, opId),
      { ...REPORT_RUN, onCreateOverview: overview === null ? onCreateOverview : undefined },
    );
    if (report && !report.cancelled) setLastRun({ requested: ids.length, durationSecs: report.durationSecs });
    if (report) takeReport(report);
  }

  const identifyButton = (
    <Button
      variant={shown ? "outline" : "default"}
      disabled={llmBlocked || running || (!onFlows && analysisBusy)}
      onClick={onFlows ? identifyFlows : identifyModules}
    >
      {running ? <span className="spinner size-3.5" /> : <Sparkles />}
      {running ? "Running" : shown ? "Identify again" : onFlows ? "Identify LLM flows" : "Identify modules"}
    </Button>
  );

  const selection: ModuleSelection | null = data && {
    modules: data.modules,
    checked: selected,
    disabled: analysisBusy,
    statuses,
    changed: changedModules,
    onOpenModule,
    onCheck: toggle,
    onOpenReport: openReport,
  };
  const showAnalyze = data !== null

  return (
    <section className="@container flex flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 grow basis-64">
          <h2 className="text-xl leading-snug font-semibold tracking-tight">{projectLabel(project)}</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {project.files.length} {project.files.length === 1 ? "file" : "files"}
            {data && ` · ${data.modules.length} ${data.modules.length === 1 ? "module" : "modules"}`}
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
          {!showAnalyze && !running && <LlmHint />}
          {identifyButton}
          {showAnalyze && (
            <AnalyzeMenu
              analyses={analyses}
              label={
                selected.size === 0
                  ? `Analyze all ${modules.length} ${modules.length === 1 ? "module" : "modules"}`
                  : `Analyze ${selected.size} ${selected.size === 1 ? "module" : "modules"}`
              }
              disabled={modules.length === 0 || modulesRunning}
              note={`${requested} ${requested === 1 ? "request" : "requests"}, one per module`}
              overviewMissing={overview === null}
              operationKey={`analysis:${repoRoot}:${project.id}`}
              onRun={run}
            />
          )}
        </div>
      </div>
      {shownError && (
        <p role="alert" className="text-sm text-destructive">
          {shownError}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Project view" className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5">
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
        {data && (view === "modules" || view === "graph") && (
          <div className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground">
              {selected.size} of {data.modules.length} selected
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={analysisBusy}
              onClick={() => setSelected(new Set(data.modules.map((m) => m.id)))}
            >
              All
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={analysisBusy}
              onClick={() => setSelected(new Set())}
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
              No LLM calls found. Searched {project.files.length} {project.files.length === 1 ? "file" : "files"} for LLM
              SDKs, endpoints and prompt files.
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                No LLM flow identified in {flows.candidates.length} candidate{" "}
                {flows.candidates.length === 1 ? "file" : "files"}.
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
              selection={reportSelection}
              onSelect={setReportSelection}
            />
          </div>
        </div>
      )}
    </section>
  );
}
