import { useRef, type ReactNode } from "react";
import { Bot, ChevronDown, FolderGit2, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { fileCount, openableProjects, projectLabel, stackLabel } from "@/lib/project";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/lib/workspaces";

type Level = "repo" | "project" | "module";

// The shrink factors are far apart so that the repo gives up its width first, then the project.
const LEVEL_WIDTH: Record<Level, { segment: string; label: string }> = {
  repo: { segment: "min-w-11 shrink-10000", label: "max-w-40" },
  project: { segment: "min-w-28 shrink-100", label: "max-w-50" },
  module: { segment: "min-w-28 shrink", label: "max-w-60" },
};

function ArrowHead() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 10 35"
      className="pointer-events-none absolute top-0 right-0 z-1 h-full w-2.5 overflow-visible fill-none stroke-title-path-line"
    >
      <path d="M0 0L10 17.5L0 35" />
    </svg>
  );
}

const projectCount = (w: Workspace) => {
  const n = openableProjects(w.repo.projects).length;
  return `${n} ${n === 1 ? "project" : "projects"}`;
};

interface Siblings {
  items: { id: string; label: string; hint: string }[];
  selectedId?: string;
  onSelect: (id: string) => void;
}

// A current segment with siblings is one menu trigger; any other has a label that navigates and a chevron.
function Segment({
  level,
  label,
  current,
  onOpen,
  siblings,
  footer,
}: {
  level: Level;
  label: string;
  current: boolean;
  onOpen: () => void;
  siblings?: Siblings;
  footer?: ReactNode; // actions below the sibling list, separated from it
}) {
  const segmentRef = useRef<HTMLDivElement>(null);
  const width = LEVEL_WIDTH[level];
  const boxClass = cn(
    "flex h-full w-full items-center gap-0.5 pr-3.5 hover:bg-background",
    level === "repo" ? "clip-arrow pl-2" : "clip-arrow-notched pl-5",
    current ? "text-white" : "text-muted-foreground hover:text-foreground",
    "data-popup-open:bg-muted data-popup-open:text-foreground has-data-popup-open:bg-muted has-data-popup-open:text-foreground",
  );
  const labelClass = cn("flex h-6.75 min-w-0 items-center gap-1.5 rounded-sm px-1", width.label);
  const chevronClass = "flex h-6.75 w-5 shrink-0 items-center justify-center rounded-sm";
  const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
  const content = (
    <>
      {level === "repo" && <FolderGit2 aria-hidden className="size-3.5 shrink-0 text-primary" />}
      <span className="truncate">{label}</span>
    </>
  );
  const labelProps = {
    title: label,
    "data-focus-id": `path:${level}`,
    "aria-current": current ? ("page" as const) : undefined,
  };

  return (
    <div ref={segmentRef} className={cn("relative h-full", width.segment, level !== "repo" && "-ml-2.5")}>
      <DropdownMenu>
        {current && siblings ? (
          <DropdownMenuTrigger {...labelProps} className={cn(boxClass, "group outline-none")}>
            <span className="flex min-w-0 items-center gap-0.5 rounded-sm group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-inset">
              <span className={labelClass}>{content}</span>
              <span className={cn(chevronClass, "text-muted-foreground")}>
                <ChevronDown aria-hidden className="size-3" />
              </span>
            </span>
          </DropdownMenuTrigger>
        ) : (
          <div className={boxClass}>
            <button type="button" {...labelProps} className={cn(labelClass, focusRing)} onClick={onOpen}>
              {content}
            </button>
            {siblings && (
              <DropdownMenuTrigger
                aria-label={`Show ${level}s`}
                className={cn(chevronClass, focusRing, "text-muted-foreground hover:text-white")}
              >
                <ChevronDown aria-hidden className="size-3" />
              </DropdownMenuTrigger>
            )}
          </div>
        )}
        {siblings && (
          <DropdownMenuContent anchor={segmentRef} alignOffset={10} className="w-auto min-w-64">
            {siblings.items.map((i) => (
              <DropdownMenuCheckboxItem
                key={i.id}
                closeOnClick
                checked={i.id === siblings.selectedId}
                onCheckedChange={() => siblings.onSelect(i.id)}
              >
                {i.label}
                <span className="ml-auto pl-6 text-xs text-muted-foreground">{i.hint}</span>
              </DropdownMenuCheckboxItem>
            ))}
            {footer && (
              <>
                <DropdownMenuSeparator />
                {footer}
              </>
            )}
          </DropdownMenuContent>
        )}
      </DropdownMenu>
      <ArrowHead />
    </div>
  );
}

// The path of the active repo on its dark strip; nothing without an active repo.
export default function TitlePath({
  workspace,
  openRepos,
  covered,
  onNavigate,
  onOpenContext,
  onActivate,
  onCloseRepo,
}: {
  workspace: Workspace | undefined;
  openRepos: Workspace[];
  covered: boolean;
  onNavigate: (projectId?: string, moduleId?: string) => void;
  onOpenContext: (path: string) => void;
  onActivate: (root: string) => void;
  onCloseRepo: (root: string) => void;
}) {
  if (!workspace) return null;
  const { repo, projectId, moduleId, contextPath } = workspace;
  const projects = openableProjects(repo.projects);
  const project = projects.find((p) => p.id === projectId);
  const modules = project ? (workspace.modules[project.id]?.modules ?? []) : [];
  const module = modules.find((m) => m.id === moduleId);
  const level: Level = module ? "module" : project || contextPath !== null ? "project" : "repo";
  const currentLevel = covered ? null : level;
  const projectSiblings: Siblings = {
    items: projects.map((p) => ({
      id: p.id,
      label: projectLabel(p),
      hint: `${stackLabel(p)} · ${fileCount(p)}`,
    })),
    selectedId: project?.id,
    onSelect: (id) => onNavigate(id),
  };

  return (
    <div data-tauri-drag-region className="relative flex h-full min-w-0">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-title-path clip-arrow" />
      <nav aria-label="Location" className="flex min-w-0 text-[0.8rem] font-medium">
        <Segment
          level="repo"
          label={repo.name}
          current={currentLevel === "repo"}
          onOpen={() => onNavigate()}
          siblings={{
            items: openRepos.map((w) => ({
              id: w.repo.root,
              label: w.repo.name,
              hint: projectCount(w),
            })),
            selectedId: repo.root,
            onSelect: onActivate,
          }}
          footer={
            <DropdownMenuItem closeOnClick onClick={() => onCloseRepo(repo.root)}>
              <X />
              Close repo
            </DropdownMenuItem>
          }
        />
        {project && (
          <Segment
            level="project"
            label={projectLabel(project)}
            current={currentLevel === "project"}
            onOpen={() => onNavigate(project.id)}
            siblings={projectSiblings}
            footer={
              repo.agentContext.length > 0 && (
                <DropdownMenuItem closeOnClick onClick={() => onOpenContext(repo.agentContext[0].path)}>
                  <Bot />
                  Agent context
                </DropdownMenuItem>
              )
            }
          />
        )}
        {contextPath !== null && (
          <Segment
            level="project"
            label="Agent context"
            current={currentLevel === "project"}
            onOpen={() => onOpenContext(contextPath)}
            siblings={projects.length > 0 ? projectSiblings : undefined}
          />
        )}
        {project && module && (
          <Segment
            level="module"
            label={module.name}
            current={currentLevel === "module"}
            onOpen={() => onNavigate(project.id, module.id)}
            siblings={{
              items: modules.map((m) => ({ id: m.id, label: m.name, hint: `${m.files.length} files` })),
              selectedId: module.id,
              onSelect: (id) => onNavigate(project.id, id),
            }}
          />
        )}
      </nav>
    </div>
  );
}
