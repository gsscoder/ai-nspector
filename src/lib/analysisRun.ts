import { startProjectAnalysis } from "@/api";
import { runOperation } from "@/lib/operations";
import { countLabel } from "@/lib/project";
import { publishReport, REPORT_RUN, type ReportScope } from "@/lib/reports";
import type { AnalysisInfo, Module, OverviewInfo } from "@/types";

// What a run analyzes: modules of a project, or files of one module.
export type AnalysisTarget =
  | { kind: "modules"; moduleIds: string[] } // at least one
  | {
      kind: "files";
      moduleId: string;
      moduleName: string;
      modulesGeneratedAt: string; // of the module list; new modules start without a last duration
      paths: string[]; // at least one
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
export function checkedModuleIds(modules: Module[], checked: Set<string>): string[] {
  const picked = checked.size > 0 ? modules.filter((m) => checked.has(m.id)) : modules;
  return picked.map((m) => m.id);
}

// Without a stored choice all files are checked.
export const checkedPaths = (files: Module["files"], checked: Set<string> | undefined): Set<string> =>
  checked ?? new Set(files.map((f) => f.path));

// The repo closed or moved.
export function forgetAnalysisRuns(repoRoot: string) {
  for (const key of [...lastRuns.keys()]) {
    if (key.startsWith(runsPrefix(repoRoot))) lastRuns.delete(key);
  }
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
  let subject: string;
  let moduleIds: string[];
  let files: string[] | undefined;
  let moduleId: string | undefined;
  let home: ReportScope;
  let lastRunKey: string;
  let lastDurationSecs: number | undefined;
  if (target.kind === "modules") {
    moduleIds = target.moduleIds;
    subject = countLabel(moduleIds.length, "module");
    home = { kind: "project" };
    lastRunKey = `${runsPrefix(repoRoot)}${projectId}`;
    const last = lastRuns.get(lastRunKey);
    // the duration of a run of another size says nothing about this one
    lastDurationSecs = last?.requested === moduleIds.length ? last.durationSecs : undefined;
  } else {
    moduleId = target.moduleId;
    moduleIds = [moduleId];
    files = target.paths;
    subject = `module ${target.moduleName}`;
    home = { kind: "module", moduleId };
    lastRunKey = `${runsPrefix(repoRoot)}${projectId}\u0000${target.modulesGeneratedAt}\u0000${moduleId}`;
    lastDurationSecs = lastRuns.get(lastRunKey)?.durationSecs;
  }
  const report = await runOperation(
    {
      title: `${analysis.name} analysis of ${subject} in ${projectName}`,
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
