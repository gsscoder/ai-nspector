import { useEffect, useRef, useState } from "react";
import { Boxes, LayoutGrid, Network, Sparkles, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import FlowsView from "@/components/FlowsView";
import GenerationProgress from "@/components/GenerationProgress";
import LlmHint from "@/components/LlmHint";
import ModuleGraph from "@/components/ModuleGraph";
import ProjectAnalysisPanel from "@/components/ProjectAnalysisPanel";
import ProjectReportView from "@/components/ProjectReportView";
import { createProjectAgentPrompt, generateFlows, generateModules, listAnalyses, loadFlows, loadModules } from "@/api";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { projectLabel } from "@/lib/project";
import { useGeneration } from "@/lib/useGeneration";
import type { AnalysisInfo, FlowsFile, ModulesFile, OverviewInfo, Project, ProjectReport } from "@/types";

// Backend texts about the LLM server, the network or the API key store (see error.rs, llm.rs, settings.rs).
// The "Set the ... in Settings." messages already name Settings.
const LLM_CONNECTION_ERROR = /LLM server|Network error|HTTP client|credential store/;

type View = "modules" | "graph" | "flows";
type Source = "modules" | "flows";
const VIEWS: { value: View; label: string; Icon: typeof Network }[] = [
  { value: "modules", label: "Modules", Icon: LayoutGrid },
  { value: "graph", label: "Graph", Icon: Network },
  { value: "flows", label: "Flows", Icon: Workflow },
];

export default function ProjectView({
  repoRoot,
  project,
  overview,
  onOpenModule,
  data,
  setData,
}: {
  repoRoot: string;
  project: Project;
  overview: OverviewInfo | null | undefined;
  onOpenModule: (id: string) => void;
  data: ModulesFile | null;
  setData: (d: ModulesFile | null) => void;
}) {
  const [modulesError, setModulesError] = useState<string | null>(null);
  const [flowsError, setFlowsError] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<Source>("modules");
  const [view, setView] = useState<View>("modules");
  const [flows, setFlows] = useState<FlowsFile | null | undefined>(undefined);
  const [analyses, setAnalyses] = useState<AnalysisInfo[]>([]);
  const [finished, setFinished] = useState<{ report: ProjectReport; requested: number } | null>(null);
  const llmBlocked = useLlmBlocked();
  const generation = useGeneration();
  const mounted = useRef(false); // a run that outlives this view must not touch the shared state
  const onFlows = view === "flows";

  useEffect(() => {
    let stale = false;
    setModulesError(null);
    loadModules(repoRoot, project.id)
      .then((d) => !stale && setData(d))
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

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const generating = generation.generating;
  const runError = lastRun === (onFlows ? "flows" : "modules") ? generation.error : null;
  const shownError = runError ?? (onFlows ? flowsError : modulesError);
  const shown = onFlows ? flows : data; // result of the active tab

  async function identifyModules() {
    setModulesError(null);
    setLastRun("modules");
    const result = await generation.run(() => generateModules(repoRoot, project.id));
    if (result && mounted.current) setData(result);
  }

  async function identifyFlows() {
    setFlowsError(null);
    setLastRun("flows");
    const result = await generation.run(() => generateFlows(repoRoot, project.id));
    if (result) setFlows(result);
  }

  const identifyButton = (
    <Button variant={shown ? "outline" : "default"} disabled={llmBlocked} onClick={onFlows ? identifyFlows : identifyModules}>
      <Sparkles />
      {shown ? "Identify again" : onFlows ? "Identify LLM flows" : "Identify modules"}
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
          {shown?.outdated && !generating && (
            <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">
              Outdated: the repo changed since {new Date(shown.generatedAt).toLocaleString()}
            </span>
          )}
          {generating ? (
            <GenerationProgress
              generation={generation}
              lastDuration={shown?.durationSecs}
              kind={onFlows ? undefined : "modules"}
            />
          ) : (
            <>
              <LlmHint />
              {identifyButton}
            </>
          )}
        </div>
      </div>
      {shownError && (
        <p role="alert" className="text-sm text-destructive">
          {shownError}
          {LLM_CONNECTION_ERROR.test(shownError) && " (LLM settings are under Settings.)"}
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
                onClick={() => setView(value)}
              >
                <Icon />
                {label}
              </Button>
            ))}
          </div>
          {!onFlows && !data && !generating && !shownError && (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center">
              <Boxes className="size-6 text-muted-foreground/60" />
              <p className="text-sm text-muted-foreground">No modules yet. Identify them to see how this project is organized.</p>
            </div>
          )}
          {view === "graph" && data && (
            <ModuleGraph repoRoot={repoRoot} projectId={project.id} modules={data.modules} onOpenModule={onOpenModule} />
          )}
          {view === "modules" && data && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {data.modules.map((m) => (
                <button
                  key={m.id}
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
          {onFlows && flows === null && !generating && !shownError && (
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
              <FlowsView key={flows.generatedAt} repoRoot={repoRoot} projectId={project.id} flows={flows} />
            </div>
          )}
          {data && finished && (
            <div hidden={onFlows}>
              <ProjectReportView
                key={finished.report.createdAt}
                report={finished.report}
                analysisName={analyses.find((a) => a.id === finished.report.analysis)?.name ?? finished.report.analysis}
                requested={finished.requested}
                createPrompt={(findings) => createProjectAgentPrompt(repoRoot, project.id, findings)}
                onClose={() => setFinished(null)}
              />
            </div>
          )}
        </div>
        {data && (
          <div hidden={onFlows} className="shrink-0">
            <ProjectAnalysisPanel
              repoRoot={repoRoot}
              projectId={project.id}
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
