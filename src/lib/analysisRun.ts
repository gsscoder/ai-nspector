import { startProjectAnalysis } from "@/api";
import { runOperation } from "@/lib/operations";
import { countLabel, filesLabel } from "@/lib/project";
import { publishReport, REPORT_RUN, type ReportScope } from "@/lib/reports";
import type { AnalysisInfo, Module, OverviewInfo } from "@/types";

// What a run analyzes: modules of a project, or files of one module.
export type AnalysisTarget =
  | {
      kind: "modules";
      modules: Pick<Module, "id" | "name">[]; // at least one
      moduleCount: number; // of the project
    }
  | {
      kind: "files";
      moduleId: string;
      moduleName: string;
      modulesGeneratedAt: string; // of the module list; new modules start without a last duration
      paths: string[]; // at least one
      fileCount: number; // of the module
    };

export interface AnalysisRun {
  repoRoot: string;
  repoName: string;
  projectId: string;
  projectName: string;
  analysis: AnalysisInfo;
  target: AnalysisTarget;
  overview: OverviewInfo | null | undefined; // null: the run waits for the repo overview
  onCreateOverview: () => void;
}

interface LastRun {
  requested: number;
  durationSecs: number;
}

// Of the last run that was not cancelled, per project and per module.
const lastRuns = new Map<string, LastRun>();

const runsPrefix = (repoRoot: string) => `${repoRoot}\u0000`;

// The busy slot: one analysis per project runs at a time.
export const analysisKey = (repoRoot: string, projectId: string) => `analysis:${repoRoot}:${projectId}`;

// No check means all modules.
export const checkedModules = (modules: Module[], checked: Set<string>): Module[] =>
  checked.size > 0 ? modules.filter((m) => checked.has(m.id)) : modules;

// Without a stored choice all files are checked.
export const checkedPaths = (files: Module["files"], checked: Set<string> | undefined): Set<string> =>
  checked ?? new Set(files.map((f) => f.path));

// The repo closed or moved.
export function forgetAnalysisRuns(repoRoot: string) {
  for (const key of [...lastRuns.keys()]) {
    if (key.startsWith(runsPrefix(repoRoot))) lastRuns.delete(key);
  }
}

// A longer list of names would not fit a task title.
const MAX_NAMED_MODULES = 3;

// What the task title says the run analyzes.
function scopeSubject(target: AnalysisTarget): string {
  if (target.kind === "files") {
    const { moduleName, paths, fileCount } = target;
    const part = paths.length === fileCount ? "" : `${paths.length} of ${filesLabel(fileCount)} of `;
    return `${part}module ${moduleName}`;
  }
  const { modules, moduleCount } = target;
  if (modules.length <= MAX_NAMED_MODULES) {
    const names = modules.map((m) => m.name).join(", ");
    return `${modules.length === 1 ? "module" : "modules"} ${names}`;
  }
  const total = countLabel(moduleCount, "module");
  return modules.length === moduleCount ? `all ${total}` : `${modules.length} of ${total}`;
}

// Runs the analysis as a task and publishes its report; a failure stays in the task.
export async function runAnalysis({
  repoRoot,
  repoName,
  projectId,
  projectName,
  analysis,
  target,
  overview,
  onCreateOverview,
}: AnalysisRun): Promise<void> {
  let moduleIds: string[];
  let files: string[] | undefined;
  let moduleId: string | undefined;
  let home: ReportScope;
  let lastRunKey: string;
  let lastDurationSecs: number | undefined;
  if (target.kind === "modules") {
    moduleIds = target.modules.map((m) => m.id);
    home = { kind: "project" };
    lastRunKey = `${runsPrefix(repoRoot)}${projectId}`;
    const last = lastRuns.get(lastRunKey);
    // the duration of a run of another size says nothing about this one
    lastDurationSecs = last?.requested === moduleIds.length ? last.durationSecs : undefined;
  } else {
    moduleId = target.moduleId;
    moduleIds = [moduleId];
    files = target.paths;
    home = { kind: "module", moduleId };
    lastRunKey = `${runsPrefix(repoRoot)}${projectId}\u0000${target.modulesGeneratedAt}\u0000${moduleId}`;
    lastDurationSecs = lastRuns.get(lastRunKey)?.durationSecs;
  }
  const report = await runOperation(
    {
      title: `${analysis.name} analysis of ${scopeSubject(target)} in ${projectName}`,
      repoRoot,
      repoName,
      key: analysisKey(repoRoot, projectId),
      projectId,
      moduleId,
      analysisId: analysis.id,
      kind: "findings",
      lastDurationSecs,
    },
    (opId) => startProjectAnalysis(repoRoot, projectId, analysis.id, moduleIds, opId, files),
    { ...REPORT_RUN, onCreateOverview: overview === null ? onCreateOverview : undefined },
  );
  if (!report) return;
  if (!report.cancelled) lastRuns.set(lastRunKey, { requested: moduleIds.length, durationSecs: report.durationSecs });
  publishReport(repoRoot, home, report);
}
