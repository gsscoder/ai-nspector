import type { ChangedFile, ChangeStatus, GitState, Module, Project } from "@/types";

export const CHANGE_STATUS: Record<ChangeStatus, { letter: string; label: string; className: string }> = {
  modified: { letter: "M", label: "Modified", className: "text-amber-700 dark:text-amber-300" },
  added: { letter: "A", label: "Added", className: "text-green-700 dark:text-green-400" },
  deleted: { letter: "D", label: "Deleted", className: "text-red-700 dark:text-red-400" },
  untracked: { letter: "?", label: "Untracked", className: "text-muted-foreground" },
  conflicted: { letter: "U", label: "Conflicted", className: "text-red-700 dark:text-red-400" },
};

export const CHANGED_CHIP = "rounded-md bg-muted px-1.5 py-0.5 font-medium text-foreground/80";

export const ADDED_TEXT = "text-green-700 dark:text-green-400";
export const DELETED_TEXT = "text-red-700 dark:text-red-400";

// True when the repo-relative path is the root or below it; "" is the repo root.
export const contains = (root: string, path: string) => root === "" || path === root || path.startsWith(`${root}/`);

// The project with the longest root that contains the path; null when none does.
export function projectOf(path: string, projects: Project[]): Project | null {
  let found: Project | null = null;
  for (const p of projects) {
    if (contains(p.root, path) && (found === null || p.root.length > found.root.length)) found = p;
  }
  return found;
}

// Empty without git, without changes, or when the repo blocks the status.
export const changesByPath = (git: GitState | null | undefined) =>
  new Map((git?.changes?.files ?? []).map((f) => [f.path, f]));

// Project id to the number of changed files; a project without changes is absent.
export function changedPerProject(changes: Map<string, ChangedFile>, projects: Project[]) {
  const counts = new Map<string, number>();
  for (const path of changes.keys()) {
    const project = projectOf(path, projects);
    if (project) counts.set(project.id, (counts.get(project.id) ?? 0) + 1);
  }
  return counts;
}

// Module id to the number of its changed files, secondary files included; a module without changes is absent.
export function changedPerModule(changes: Map<string, ChangedFile>, modules: Module[]) {
  const counts = new Map<string, number>();
  for (const m of modules) {
    const count = m.files.filter((f) => changes.has(f.path)).length;
    if (count > 0) counts.set(m.id, count);
  }
  return counts;
}
