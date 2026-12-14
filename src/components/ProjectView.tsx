import { useEffect, useState } from "react";
import { Boxes, LayoutGrid, Network, Sparkles, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import FlowsView from "@/components/FlowsView";
import LlmHint from "@/components/LlmHint";
import ModuleGraph from "@/components/ModuleGraph";
import ProjectAnalysisPanel from "@/components/ProjectAnalysisPanel";
import ProjectReportView from "@/components/ProjectReportView";
import { createProjectAgentPrompt, generateFlows, generateModules, listAnalyses, loadFlows, loadModules } from "@/api";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { runOperation, useOperationRunning } from "@/lib/operations";
import { projectLabel } from "@/lib/project";
import type { AnalysisInfo, FlowsFile, ModulesFile, OverviewInfo, Project, ProjectReport, ProjectTab } from "@/types";

const VIEWS: { value: ProjectTab; label: string; Icon: typeof Network }[] = [
  { value: "modules", label: "Modules", Icon: LayoutGrid },
  { value: "graph", label: "Graph", Icon: Network },
  { value: "flows", label: "Flows", Icon: Workflow },
];

export default function ProjectView({
  repoRoot,
  repoName,
  project,
  active,
  overview,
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
  const [finished, setFinished] = useState<{ report: ProjectReport; requested: number } | null>(null);
  const llmBlocked = useLlmBlocked();
  const modulesRunning = useOperationRunning(`modules:${repoRoot}:${project.id}`);
  const flowsRunning = useOperationRunning(`flows:${repoRoot}:${project.id}`);
  const onFlows = view === "flows";
  const showView = (value: ProjectTab) => onViewChange(() => value);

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

  async function identifyModules() {
    setModulesError(null);
    const result = await runOperation(
      {
        title: `Identifying modules in ${projectLabel(project)}`,
        repoRoot,
        repoName,
        key: `modules:${repoRoot}:${project.id}`,
        projectId: project.id,
        onOpen: () => onViewChange((current) => (current === "flows" ? "modules" : current)),
        kind: "modules",
        lastDurationSecs: data?.durationSecs,
      },
      (opId) => generateModules(repoRoot, project.id, opId),
    );
    if (result) setData(project.id, result);
  }

  async function identifyFlows() {
    setFlowsError(null);
    const result = await runOperation(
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
    if (result) setFlows(result);
  }

  const identifyButton = (
    <Button
      variant={shown ? "outline" : "default"}
      disabled={llmBlocked || running}
      onClick={onFlows ? identifyFlows : identifyModules}
    >
      {running ? <span className="spinner size-3.5" /> : <Sparkles />}
      {running ? "Running" : shown ? "Identify again" : onFlows ? "Identify LLM flows" : "Identify modules"}
    </Button>
  );

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">{projectLabel(project)}</h2>
          <p className="text-sm text-muted-foreground">
            {project.files.length} {project.files.length === 1 ? "file" : "files"}
            {data && ` · ${data.modules.length} ${data.modules.length === 1 ? "module" : "modules"}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {shown?.outdated && !running && (
            <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">
              Outdated: the repo changed since {new Date(shown.generatedAt).toLocaleString()}
            </span>
          )}
          {!running && <LlmHint />}
          {identifyButton}
        </div>
      </div>
      {shownError && (
        <p role="alert" className="text-sm text-destructive">
          {shownError}
        </p>
      )}
      <div className="flex items-start gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div role="group" aria-label="Project view" className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5">
            {VIEWS.map(({ value, label, Icon }) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={view === value ? "secondary" : "ghost"}
                className={view === value ? "" : "text-muted-foreground"}
                aria-pressed={view === value}
                data-focus-id={`tab:${value}`}
                onClick={() => showView(value)}
              >
                <Icon />
                {label}
              </Button>
            ))}
          </div>
          {!onFlows && !data && !running && !shownError && (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center">
              <Boxes className="size-6 text-muted-foreground/60" />
              <p className="text-sm text-muted-foreground">No modules yet. Identify them to see how this project is organized.</p>
            </div>
          )}
          {view === "graph" && active && data && (
            <ModuleGraph repoRoot={repoRoot} projectId={project.id} modules={data.modules} onOpenModule={onOpenModule} />
          )}
          {view === "modules" && data && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {data.modules.map((m) => (
                <button
                  key={m.id}
                  data-focus-id={`module:${m.id}`}
                  className="flex flex-col rounded-xl border bg-card p-4 text-left outline-none transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  onClick={() => onOpenModule(m.id)}
                >
                  <div className="font-medium">{m.name}</div>
                  <div className="mt-1 text-sm text-muted-foreground">{m.purpose}</div>
                  <div className="mt-auto pt-3 text-xs text-muted-foreground">
                    {m.files.length} {m.files.length === 1 ? "file" : "files"}
                  </div>
                </button>
              ))}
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
                  No LLM calls found. Searched {project.files.length} {project.files.length === 1 ? "file" : "files"} for
                  LLM SDKs, endpoints and prompt files.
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
          {data && finished && (
            <div hidden={onFlows}>
              <ProjectReportView
                key={finished.report.createdAt}
                report={finished.report}
                analysisName={analysisName(finished.report.analysis)}
                requested={finished.requested}
                promptTask={{
                  title: `Writing agent prompt for ${analysisName(finished.report.analysis)} in ${projectLabel(project)}`,
                  repoRoot,
                  repoName,
                  key: `agent-prompt:${repoRoot}:${project.id}:${finished.report.analysis}`,
                  projectId: project.id,
                }}
                createPrompt={(findings, opId) => createProjectAgentPrompt(repoRoot, project.id, findings, opId)}
                onClose={() => setFinished(null)}
              />
            </div>
          )}
        </div>
        {data && (
          <div hidden={onFlows} className="shrink-0">
            <ProjectAnalysisPanel
              repoRoot={repoRoot}
              repoName={repoName}
              projectId={project.id}
              projectName={projectLabel(project)}
              modules={data.modules}
              analyses={analyses}
              overviewMissing={overview === null}
              onReport={(report, requested) => setFinished({ report, requested })}
            />
          </div>
        )}
      </div>
    </section>
  );
}
