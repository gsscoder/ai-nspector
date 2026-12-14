import type { Language, Project, ProjectReport } from "@/types";

export const STACK: Record<Language, string> = {
  python: "Python",
  dotnet: ".NET",
  typescript: "JavaScript / TypeScript",
  rust: "Rust",
  go: "Go",
  other: "Other",
};

export const stackLabel = (p: Project) => p.languages.map((language) => STACK[language]).join(" + ");

export const splitPath = (path: string) => {
  const i = path.lastIndexOf("/");
  return { name: path.slice(i + 1), dir: i < 0 ? "" : path.slice(0, i) };
};

// The finished-task text of an analysis run; `requested` is the number of modules the run was asked to analyze.
export const reportSummary = (report: ProjectReport, requested: number) =>
  report.cancelled
    ? `${report.modules.length} of ${requested} modules finished`
    : `Findings in ${report.modules.filter((m) => m.status === "done").length} of ${requested} modules`;

// A root project is labelled by its role; without a clear role (monolith) it is just "root".
export const projectLabel = (p: Project) => {
  if (p.root !== "" || p.language === "other") return p.name;
  return p.role === "unknown" ? "root" : `${p.role} (root)`;
};
