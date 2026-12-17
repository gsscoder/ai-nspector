import { useCallback, useEffect, useState } from "react";
import {
  AppWindow,
  ChevronDown,
  ChevronRight,
  CircleQuestionMark,
  FlaskConical,
  FolderGit2,
  Layers,
  Library,
  Monitor,
  Server,
  Shapes,
  Terminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import ModuleView from "@/components/ModuleView";
import OverviewBar from "@/components/OverviewBar";
import OverviewDialog from "@/components/OverviewDialog";
import ProjectView from "@/components/ProjectView";
import { startWaitingOperations } from "@/lib/operations";
import { fileCount, openableProjects, projectLabel, stackLabel } from "@/lib/project";
import { moduleKey, type UiChange, type Workspace } from "@/lib/workspaces";
import type { ModulesFile, OverviewInfo, OverviewState, Role } from "@/types";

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

function Crumb({
  label,
  items,
  selected,
  onSelect,
}: {
  label: string;
  items: { id: string; label: string; hint?: string }[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>
        {label}
        <ChevronDown className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-auto min-w-64">
        {items.map((i) => (
          <DropdownMenuCheckboxItem key={i.id} checked={i.id === selected} onCheckedChange={() => onSelect(i.id)}>
            {i.label}
            {i.hint && <span className="ml-auto pl-6 text-xs text-muted-foreground">{i.hint}</span>}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function RepoScreen({
  workspace,
  onNavigate,
  onOverviewState,
  onUiChange,
  onClose,
}: {
  workspace: Workspace;
  onNavigate: (projectId?: string, moduleId?: string) => void;
  onOverviewState: (state: OverviewState | undefined) => void;
  onUiChange: (change: UiChange) => void;
  onClose: () => void;
}) {
  const { repo, overviewState, projectId, moduleId, visitedProjects, visitedModules } = workspace;
  const [data, setData] = useState<Record<string, ModulesFile | null>>({});
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const setProjectData = useCallback(
    (id: string, modules: ModulesFile | null) => setData((all) => ({ ...all, [id]: modules })),
    [],
  );
  const projects = openableProjects(repo.projects);
  const samples = repo.projects.filter((p) => p.sample);
  const project = projects.find((p) => p.id === projectId);
  const projectData = project ? data[project.id] : null;
  const module = projectData?.modules.find((m) => m.id === moduleId);
  // A saved or stale module id that the project no longer has: show the project.
  useEffect(() => {
    if (project && moduleId !== null && projectData !== undefined && !module) onNavigate(project.id);
  }, [project, moduleId, projectData, module, onNavigate]);
  useEffect(() => {
    if (overviewState?.kind === "ready") startWaitingOperations(repo.root);
  }, [overviewState, repo.root]);
  const projectName = (id: string) => {
    const found = projects.find((p) => p.id === id);
    return found ? projectLabel(found) : id;
  };
  // undefined: not known yet or the load failed; null: the repo has no usable overview.
  const overview: OverviewInfo | null | undefined =
    overviewState === undefined ? undefined : overviewState.kind === "ready" ? overviewState.info : null;

  return (
    <div className="flex h-full flex-col gap-6">
      <nav className="-mx-2.5 flex items-center gap-1 text-sm">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onNavigate()}
        >
          <FolderGit2 className="text-primary" />
          {repo.name}
        </Button>
        {project && <ChevronRight className="size-3.5 text-muted-foreground/50" />}
        {project && (
          <Crumb
            label={projectLabel(project)}
            selected={project.id}
            items={projects.map((p) => ({
              id: p.id,
              label: projectLabel(p),
              hint: `${stackLabel(p)} · ${fileCount(p)}`,
            }))}
            onSelect={(id) => onNavigate(id)}
          />
        )}
        {module && project && projectData && (
          <>
            <ChevronRight className="size-3.5 text-muted-foreground/50" />
            <Crumb
              label={module.name}
              selected={module.id}
              items={projectData.modules.map((m) => ({ id: m.id, label: m.name, hint: `${m.files.length} files` }))}
              onSelect={(id) => onNavigate(project.id, id)}
            />
          </>
        )}
        <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={onClose}>
          <X />
          Close repo
        </Button>
      </nav>
      <OverviewBar
        repoRoot={repo.root}
        overview={overview}
        expanded={workspace.overviewExpanded}
        onExpandedChange={(expanded) => onUiChange({ kind: "overviewExpanded", expanded })}
        onOpenDialog={() => setOverviewOpen(true)}
      />
      {repo.projects.length === 0 ? (
        <p className="text-sm text-muted-foreground">No projects found in {repo.root}.</p>
      ) : !project ? (
        <section className="flex flex-col gap-4">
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
                </div>
              </button>
            ))}
          </div>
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
              project={visited}
              active={active}
              overview={overview}
              onCreateOverview={() => setOverviewOpen(true)}
              data={data[id] ?? null}
              setData={setProjectData}
              view={workspace.tabs[id] ?? "modules"}
              onViewChange={(next) => onUiChange({ kind: "tab", projectId: id, next })}
              flowId={workspace.flows[id]}
              onFlowChange={(flowId) => onUiChange({ kind: "flow", projectId: id, flowId })}
              onOpenModule={(opened) => onNavigate(id, opened)}
            />
          </div>
        );
      })}
      {visitedModules.map((ref) => {
        const visited = data[ref.projectId]?.modules.find((m) => m.id === ref.moduleId);
        if (!visited) return null;
        return (
          <div key={`${ref.projectId}:${data[ref.projectId]?.generatedAt}:${ref.moduleId}`} hidden={visited !== module} className="flex flex-1 flex-col">
            <ModuleView
              repoRoot={repo.root}
              repoName={repo.name}
              projectId={ref.projectId}
              projectName={projectName(ref.projectId)}
              module={visited}
              overview={overview}
              onCreateOverview={() => setOverviewOpen(true)}
              selectedFile={workspace.files[moduleKey(ref.projectId, visited.id)]}
              onSelectFile={(path) =>
                onUiChange({ kind: "file", projectId: ref.projectId, moduleId: visited.id, path })
              }
            />
          </div>
        );
      })}
      {overviewOpen && (
        <OverviewDialog
          repo={repo}
          overview={overview ?? null}
          onGenerated={(info) => {
            onOverviewState({ kind: "ready", info });
            setOverviewOpen(false);
          }}
          onClose={() => setOverviewOpen(false)}
        />
      )}
    </div>
  );
}
