import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  AppWindow,
  ChevronDown,
  ChevronRight,
  CircleQuestionMark,
  FlaskConical,
  Layers,
  Library,
  Monitor,
  Server,
  Shapes,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { fileMetrics } from "@/api";
import { Button } from "@/components/ui/button";
import AgentContextCard from "@/components/AgentContextCard";
import AgentContextView from "@/components/AgentContextView";
import type { MetricsState } from "@/components/FileMetrics";
import ModuleView from "@/components/ModuleView";
import ProjectView from "@/components/ProjectView";
import { CHANGED_CHIP, changedPerProject, changesByPath } from "@/lib/changes";
import { CoveredContext, useFsReload } from "@/lib/fsChanges";
import { startWaitingOperations } from "@/lib/operations";
import { fileCount, openableProjects, projectLabel, stackLabel } from "@/lib/project";
import { restoreFocus } from "@/lib/session";
import { contextFileIn, moduleKey, type UiChange, type Workspace } from "@/lib/workspaces";
import type { FlowsFile, ModulesFile, Role } from "@/types";

const NONE_CHECKED = new Set<string>();

const ROLE_ICON: Record<Role, LucideIcon> = {
  backend: Server,
  frontend: AppWindow,
  desktop: Monitor,
  fullstack: Layers,
  library: Library,
  cli: Terminal,
  fixture: Shapes,
  test: FlaskConical,
  unknown: CircleQuestionMark,
};

function RoleIcon({ role }: { role: Role }) {
  const Icon = ROLE_ICON[role];
  return <Icon role="img" aria-label={`${role} project`} className="size-4 shrink-0 text-muted-foreground" />;
}

export default function RepoScreen({
  workspace,
  onNavigate,
  onUiChange,
  onModules,
  onFlows,
}: {
  workspace: Workspace;
  onNavigate: (projectId?: string, moduleId?: string) => void;
  onUiChange: (change: UiChange) => void;
  onModules: (root: string, projectId: string, modules: ModulesFile | null) => void;
  onFlows: (root: string, projectId: string, flows: FlowsFile | null) => void;
}) {
  const { repo, overviewState, projectId, moduleId, visitedProjects, visitedModules } = workspace;
  const contextPath = workspace.contextPath === null ? null : contextFileIn(repo, workspace.contextPath);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const covered = useContext(CoveredContext);
  // Both must stay stable: the load effects of ProjectView depend on them.
  const setProjectModules = useCallback(
    (id: string, modules: ModulesFile | null) => onModules(repo.root, id, modules),
    [onModules, repo.root],
  );
  const setProjectFlows = useCallback(
    (id: string, flows: FlowsFile | null) => onFlows(repo.root, id, flows),
    [onFlows, repo.root],
  );
  const projects = openableProjects(repo.projects);
  const changes = useMemo(() => changesByPath(workspace.git), [workspace.git]);
  const changedProjects = useMemo(() => changedPerProject(changes, repo.projects), [changes, repo.projects]);
  const samples = repo.projects.filter((p) => p.sample);
  const project = projects.find((p) => p.id === projectId);
  const projectData = project ? workspace.modules[project.id] : null;
  const module = projectData?.modules.find((m) => m.id === moduleId);
  // A saved or stale module id that the project no longer has: show the project.
  useEffect(() => {
    // A navigation activates its repo, so a covered one waits until it shows.
    if (!covered && project && moduleId !== null && projectData !== undefined && !module) onNavigate(project.id);
  }, [covered, project, moduleId, projectData, module, onNavigate]);
  useEffect(() => {
    if (overviewState?.kind === "ready") startWaitingOperations(repo.root);
  }, [overviewState, repo.root]);
  // Metrics of the project of the shown module, shared by its module views. A module view that shows
  // again and a change of a project file load them again; the last result of the same commit stays during the load.
  const [metrics, setMetrics] = useState<{ projectId: string; commit: string | null; state: MetricsState } | null>(null);
  const measuredProject = module ? project?.id : undefined;
  const shownModule = module?.id;
  const reload = useFsReload(workspace.fs, project?.root ?? "", module !== undefined);
  useEffect(() => {
    if (measuredProject === undefined) return;
    let stale = false;
    const store = (state: MetricsState) =>
      !stale && setMetrics({ projectId: measuredProject, commit: repo.commit, state });
    fileMetrics(repo.root, measuredProject)
      .then((list) => store({ files: new Map(list.map((f) => [f.path, f])) }))
      .catch((e) => store({ error: String(e) }));
    return () => {
      stale = true;
    };
  }, [repo.root, repo.commit, measuredProject, shownModule, reload]);
  // Focus follows the agent context screen: its title on open, the subcard of the selected file on return. A screen
  // that is open on mount comes from the session, which restores its own focus.
  const shownContext = useRef(contextPath);
  useEffect(() => {
    const previous = shownContext.current;
    shownContext.current = contextPath;
    if (previous === null && contextPath !== null) restoreFocus("context:title");
    if (previous === null || contextPath !== null || projectId !== null) return;
    const group = repo.agentContext.find((f) => f.path === previous)?.group;
    if (group !== undefined) restoreFocus(`context-group:${group}`);
  }, [contextPath, projectId, repo.agentContext]);
  const openContext = (path: string) => onUiChange({ kind: "context", path });
  const projectName = (id: string) => {
    const found = projects.find((p) => p.id === id);
    return found ? projectLabel(found) : id;
  };
  return (
    <div className="flex h-full flex-col gap-6">
      {contextPath !== null ? (
        <AgentContextView
          repoRoot={repo.root}
          commit={repo.commit}
          files={repo.agentContext}
          changes={changes}
          selected={contextPath}
          onSelect={openContext}
          fs={workspace.fs}
        />
      ) : !project ? (
        <section className="flex flex-col gap-4">
          {repo.projects.length === 0 ? (
            <p className="text-sm text-muted-foreground">No projects found in {repo.root}.</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {projects.map((p) => (
                <button
                  key={p.id}
                  data-focus-id={`project:${p.id}`}
                  className="rounded-xl border bg-card p-4 text-left outline-none transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  onClick={() => onNavigate(p.id)}
                >
                  <div className="flex items-center gap-2 font-medium">
                    <RoleIcon role={p.role} />
                    {projectLabel(p)}
                  </div>
                  <div className="truncate text-sm text-muted-foreground">{p.root === "" ? "repo root" : p.root}</div>
                  <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                    <span
                      className="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-medium text-foreground/80"
                      title={[stackLabel(p), ...p.frameworks].join(" · ")}
                    >
                      {[stackLabel(p), ...p.frameworks].join(" · ")}
                    </span>
                    <span className="shrink-0">{fileCount(p)}</span>
                    {changedProjects.has(p.id) && (
                      <span className={`shrink-0 ${CHANGED_CHIP}`}>{changedProjects.get(p.id)} changed</span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
          <AgentContextCard files={repo.agentContext} changedPaths={new Set(changes.keys())} onOpen={openContext} />
          {samples.length > 0 && (
            <div className="px-1.5">
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                aria-expanded={samplesOpen}
                onClick={() => setSamplesOpen(!samplesOpen)}
              >
                {samplesOpen ? <ChevronDown /> : <ChevronRight />}
                Samples and test data ({samples.length})
              </Button>
              {samplesOpen && (
                <ul className="mt-1 grid grid-cols-[fit-content(50%)_minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-2.5">
                  {samples.map((p) => (
                    <li key={p.id} className="col-span-full grid grid-cols-subgrid items-baseline text-xs text-muted-foreground">
                      <span className="font-medium wrap-anywhere text-foreground/80">{projectLabel(p)}</span>
                      <span className="truncate" title={p.root}>
                        {p.root}
                      </span>
                      <span className="text-right tabular-nums">{fileCount(p)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      ) : null}
      {visitedProjects.map((id) => {
        const visited = projects.find((p) => p.id === id);
        if (!visited) return null;
        const active = visited.id === projectId && !module;
        return (
          <div key={id} hidden={!active} className="flex flex-1 flex-col">
            <ProjectView
              repoRoot={repo.root}
              repoName={repo.name}
              commit={repo.commit}
              changes={changes}
              project={visited}
              active={active}
              data={workspace.modules[id] ?? null}
              setData={setProjectModules}
              flows={workspace.flowResults[id]}
              setFlows={setProjectFlows}
              view={workspace.tabs[id] ?? "modules"}
              fs={workspace.fs}
              onViewChange={(next) => onUiChange({ kind: "tab", projectId: id, next })}
              flowId={workspace.flows[id]}
              onFlowChange={(flowId) => onUiChange({ kind: "flow", projectId: id, flowId })}
              checked={workspace.checkedModules[id] ?? NONE_CHECKED}
              onCheck={(moduleIds) => onUiChange({ kind: "checkedModules", projectId: id, moduleIds })}
              onOpenModule={(opened) => onNavigate(id, opened)}
            />
          </div>
        );
      })}
      {visitedModules.map((ref) => {
        const file = workspace.modules[ref.projectId];
        const visited = file?.modules.find((m) => m.id === ref.moduleId);
        if (!file || !visited) return null;
        return (
          <div key={`${ref.projectId}:${file.generatedAt}:${ref.moduleId}`} hidden={visited !== module} className="flex flex-1 flex-col">
            <ModuleView
              repoRoot={repo.root}
              repoName={repo.name}
              commit={repo.commit}
              changes={changes}
              projectId={ref.projectId}
              projectName={projectName(ref.projectId)}
              module={visited}
              visible={visited === module}
              fs={workspace.fs}
              metrics={metrics?.projectId === ref.projectId && metrics.commit === repo.commit ? metrics.state : null}
              selectedFile={workspace.files[moduleKey(ref.projectId, visited.id)]}
              onSelectFile={(path) =>
                onUiChange({ kind: "file", projectId: ref.projectId, moduleId: visited.id, path })
              }
              checkedFiles={workspace.checkedFiles[moduleKey(ref.projectId, visited.id)]}
              onCheckFiles={(paths) =>
                onUiChange({ kind: "checkedFiles", projectId: ref.projectId, moduleId: visited.id, paths })
              }
            />
          </div>
        );
      })}
    </div>
  );
}
