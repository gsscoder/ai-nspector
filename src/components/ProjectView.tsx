import { useEffect, useRef, useState } from "react";
import { Boxes, FileText, LayoutGrid, Network, Sparkles, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import AnalyzeMenu from "@/components/AnalyzeMenu";
import FlowsView from "@/components/FlowsView";
import LlmHint from "@/components/LlmHint";
import { ModuleCardGrid, type ModuleSelection } from "@/components/ModuleCard";
import ModuleGraph from "@/components/ModuleGraph";
import ProjectReportView from "@/components/ProjectReportView";
import {
  createProjectAgentPrompt,
  generateFlows,
  generateModules,
  listAnalyses,
  loadFlows,
  loadModules,
  startProjectAnalysis,
} from "@/api";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { runOperation, useOperationBusy, useOperationRunning } from "@/lib/operations";
import { projectLabel, reportSummary } from "@/lib/project";
import type {
  AnalysisInfo,
  FlowsFile,
  ModuleReport,
  ModulesFile,
  OverviewInfo,
  Project,
  ProjectReport,
  ProjectTab,
} from "@/types";

const VIEWS: { value: ProjectTab; label: string; Icon: typeof Network }[] = [
  { value: "modules", label: "Modules", Icon: LayoutGrid },
  { value: "graph", label: "Graph", Icon: Network },
  { value: "flows", label: "Flows", Icon: Workflow },
];

// The last analysis run. `modulesAt` is the `generatedAt` of the modules it ran on.
interface AnalysisResult {
  report: ProjectReport;
  requested: number;
  modulesAt: string;
  selectedId: string | undefined;
  open: boolean;
  unread: boolean;
}

export default function ProjectView({
  repoRoot,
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
}: {
  repoRoot: string;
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
}) {
  const [modulesError, setModulesError] = useState<string | null>(null);
  const [flowsError, setFlowsError] = useState<string | null>(null);
  const [flows, setFlows] = useState<FlowsFile | null | undefined>(undefined);
  const [analyses, setAnalyses] = useState<AnalysisInfo[]>([]);
  // Modules to analyze; none checked means all.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<AnalysisResult | null>(null);
  // The last run that was not cancelled; a cancelled run replaces the report but not this.
  const [lastRun, setLastRun] = useState<{ requested: number; durationSecs: number } | null>(null);
  const reportTab = useRef<HTMLButtonElement>(null);
  const llmBlocked = useLlmBlocked();
  const modulesRunning = useOperationRunning(`modules:${repoRoot}:${project.id}`);
  const flowsRunning = useOperationRunning(`flows:${repoRoot}:${project.id}`);
  const analysisBusy = useOperationBusy(`analysis:${repoRoot}:${project.id}`);
  // The report is not a saved `ProjectTab`: it does not exist after a restart.
  const shownTab = result?.open ? "report" : view;
  const onFlows = shownTab === "flows";
  const closeReport = () => setResult((r) => (r?.open ? { ...r, open: false } : r));
  const showView = (value: ProjectTab) => {
    closeReport();
    onViewChange(() => value);
  };

  useEffect(() => {
    let stale = false;
    setModulesError(null);
    loadModules(repoRoot, project.id)
      .then((d) => !stale && setData(project.id, d))
      .catch((e) => !stale && setModulesError(String(e)));
    return () => {
      stale = true;
    };
  }, [repoRoot, project.id, setData]);

  useEffect(() => {
    if (!onFlows || flows !== undefined) return;
    let stale = false;
    setFlowsError(null);
    loadFlows(repoRoot, project.id)
      .then((f) => !stale && setFlows(f))
      .catch((e) => !stale && setFlowsError(String(e)));
    return () => {
      stale = true;
    };
  }, [repoRoot, project.id, onFlows, flows]);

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
  const requested = selected.size > 0 ? selected.size : modules.length;
  const statuses = new Map<string, ModuleReport["status"]>();
  if (result?.modulesAt === data?.generatedAt) result?.report.modules.forEach((r) => statuses.set(r.moduleId, r.status));

  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  }

  function openReport(moduleId: string) {
    setResult((r) => (r ? { ...r, selectedId: moduleId, open: true, unread: false } : r));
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
        onOpen: () => {
          closeReport();
          onViewChange((current) => (current === "flows" ? "modules" : current));
        },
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
    if (identified) setFlows(identified);
  }

  async function run(analysisId: string) {
    if (!data) return;
    const ids = selected.size > 0 ? data.modules.filter((m) => selected.has(m.id)).map((m) => m.id) : data.modules.map((m) => m.id);
    const modulesAt = data.generatedAt;
    let made: ProjectReport | null = null; // the report of this run; its task opens no other
    const report = await runOperation(
      {
        title: `${analysisName(analysisId)} analysis of ${ids.length} ${ids.length === 1 ? "module" : "modules"} in ${projectLabel(project)}`,
        repoRoot,
        repoName,
        key: `analysis:${repoRoot}:${project.id}`,
        projectId: project.id,
        kind: "findings",
        lastDurationSecs: lastRun?.requested === ids.length ? lastRun.durationSecs : undefined,
        onOpen: () => setResult((r) => (made && r?.report === made ? { ...r, open: true, unread: false } : r)),
      },
      (opId) => startProjectAnalysis(repoRoot, project.id, analysisId, ids, opId),
      {
        summary: (r) => reportSummary(r, ids.length),
        cancelled: (r) => r.cancelled,
        onCreateOverview: overview === null ? onCreateOverview : undefined,
      },
    );
    made = report;
    if (report && !report.cancelled) setLastRun({ requested: ids.length, durationSecs: report.durationSecs });
    if (report && report.modules.length > 0) {
      setResult((r) => ({
        report,
        requested: ids.length,
        modulesAt,
        selectedId: undefined,
        open: r?.open ?? false,
        unread: !r?.open,
      }));
    }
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
    onOpenModule,
    onCheck: toggle,
    onOpenReport: openReport,
  };
  const showAnalyze = data !== null
  const tabClass = (tab: ProjectTab | "report") => (shownTab === tab ? "" : "text-muted-foreground");
  const tabVariant = (tab: ProjectTab | "report") => (shownTab === tab ? "secondary" : "ghost");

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
              type="button"
              size="sm"
              variant={tabVariant(value)}
              className={tabClass(value)}
              aria-pressed={shownTab === value}
              data-focus-id={`tab:${value}`}
              onClick={() => showView(value)}
            >
              <Icon />
              {label}
            </Button>
          ))}
          <Button
            ref={reportTab}
            type="button"
            size="sm"
            variant={tabVariant("report")}
            className={tabClass("report")}
            aria-pressed={shownTab === "report"}
            disabled={!result}
            onClick={() => setResult((r) => (r ? { ...r, open: true, unread: false } : r))}
          >
            <FileText />
            Report
            {result?.unread && (
              <>
                <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
                <span className="sr-only">new</span>
              </>
            )}
          </Button>
        </div>
        {data && (shownTab === "modules" || shownTab === "graph") && (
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
      {(shownTab === "modules" || shownTab === "graph") && !data && !running && !shownError && (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center">
          <Boxes className="size-6 text-muted-foreground/60" />
          <p className="text-sm text-muted-foreground">No modules yet. Identify them to see how this project is organized.</p>
        </div>
      )}
      {shownTab === "graph" && active && selection && (
        <ModuleGraph repoRoot={repoRoot} projectId={project.id} {...selection} />
      )}
      {shownTab === "modules" && selection && (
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
            repoName={repoName}
            projectId={project.id}
            projectName={projectLabel(project)}
            flows={flows}
            selectedId={flowId}
            onSelect={onFlowChange}
            onShowFlows={() => showView("flows")}
          />
        </div>
      )}
      {data && result && (
        <div hidden={shownTab !== "report"} className="relative min-h-96 flex-1">
          <div className="absolute inset-0 flex flex-col">
            <ProjectReportView
              key={result.report.createdAt}
              active={shownTab === "report"}
              report={result.report}
              analysisName={analysisName(result.report.analysis)}
              requested={result.requested}
              selectedId={result.selectedId}
              onSelect={(id) => setResult((r) => (r ? { ...r, selectedId: id } : r))}
              promptTask={{
                title: `Writing agent prompt for ${analysisName(result.report.analysis)} in ${projectLabel(project)}`,
                repoRoot,
                repoName,
                key: `agent-prompt:${repoRoot}:${project.id}:${result.report.analysis}`,
                projectId: project.id,
              }}
              createPrompt={(findings, opId) => createProjectAgentPrompt(repoRoot, project.id, findings, opId)}
            />
          </div>
        </div>
      )}
    </section>
  );
}
