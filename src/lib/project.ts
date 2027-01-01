import type { Language, ModuleReport, Project, Report } from "@/types";

export const STACK: Record<Language, string> = {
  python: "Python",
  dotnet: ".NET",
  typescript: "JavaScript / TypeScript",
  rust: "Rust",
  go: "Go",
  other: "Other",
};

export const stackLabel = (p: Project) => p.languages.map((language) => STACK[language]).join(" + ");

// For a noun with a regular plural.
export const countLabel = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const filesLabel = (count: number) => countLabel(count, "file");

export const fileCount = (p: Project) => filesLabel(p.files.length);

export const openableProjects = (projects: Project[]) => projects.filter((p) => !p.sample);

export const splitPath = (path: string) => {
  const i = path.lastIndexOf("/");
  return { name: path.slice(i + 1), dir: i < 0 ? "" : path.slice(0, i) };
};

export const STATUS_BADGE: Record<ModuleReport["status"], { label: string; className: string }> = {
  done: { label: "Findings", className: "bg-muted text-foreground/80" },
  nothingFound: { label: "Nothing found", className: "bg-muted text-neutral-600 dark:text-muted-foreground" },
  failed: { label: "Failed", className: "bg-destructive/10 text-red-800 dark:bg-destructive/20 dark:text-destructive" },
};

export const WARNING_CHIP = "rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-800 dark:text-amber-300";

// The finished-task text of an analysis run.
export const reportSummary = (report: Report) => {
  if (report.cancelled) return `${report.modules.length} of ${report.requested} modules finished`;
  if (report.modules.every((m) => m.status === "nothingFound")) return "No findings";
  return `Findings in ${report.modules.filter((m) => m.status === "done").length} of ${report.requested} modules`;
};

// A root project is labelled by its role; without a clear role (monolith) it is just "root".
export const projectLabel = (p: Project) => {
  if (p.root !== "" || p.language === "other") return p.name;
  return p.role === "unknown" ? "root" : `${p.role} (root)`;
};

// Surface of a popover that holds a list; the caller adds the width.
export const LIST_POPUP =
  "z-50 flex max-h-(--available-height) max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";
