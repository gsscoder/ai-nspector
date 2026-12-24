import type { ModuleReport, Report } from "@/types";

export interface AnalysisState {
  kind: "notRun" | "findings" | "nothingFound" | "failed" | "cancelled" | "running" | "waiting" | "queued";
  text: string; // of an outdated result: without the "Outdated" word
  outdated: boolean;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function age(createdAt: string, now: number): string {
  const elapsed = now - Date.parse(createdAt);
  if (elapsed < MINUTE_MS) return "just now";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)} h ago`;
  if (elapsed < 7 * DAY_MS) return `${Math.floor(elapsed / DAY_MS)} d ago`;
  return new Date(createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// Findings win over failures, and failures over nothing found.
const STATUS_RANK: Record<ModuleReport["status"], number> = { done: 2, failed: 1, nothingFound: 0 };

export interface ModuleResult {
  status: ModuleReport["status"];
  reportId: string; // of the report that supplied the status
}

interface NewestResult {
  moduleId: string;
  status: ModuleReport["status"];
  report: Report; // that supplied the status
}

// The newest result of each analysis on each module, from reports listed newest first.
function newestResults(reports: Report[]): NewestResult[] {
  const results = new Map<string, NewestResult>(); // by analysis and module
  for (const report of reports) {
    for (const { moduleId, status } of report.modules) {
      const key = `${report.analysis}\u0000${moduleId}`;
      if (!results.has(key)) results.set(key, { moduleId, status, report });
    }
  }
  return [...results.values()];
}

// By module id, over all analyses in the reports, which are listed newest first. Of equal results the newest one
// counts. A report older than the modules describes other modules.
export function moduleResults(reports: Report[], modulesGeneratedAt: string): Map<string, ModuleResult> {
  const current = reports.filter(
    (r) => r.kind === "modules" && Date.parse(r.createdAt) > Date.parse(modulesGeneratedAt),
  );
  const results = new Map<string, ModuleResult>();
  for (const { moduleId, status, report } of newestResults(current)) {
    const best = results.get(moduleId);
    if (!best || STATUS_RANK[status] > STATUS_RANK[best.status]) results.set(moduleId, { status, reportId: report.id });
  }
  return results;
}

function outcome(results: NewestResult[], moduleId: string | undefined): { kind: AnalysisState["kind"]; text: string } {
  const found = results.filter((r) => r.status === "done").length;
  const failed = results.filter((r) => r.status === "failed").length;
  // a cancelled or a smaller run leaves modules without a result
  const total = Math.max(results.length, ...results.map((r) => r.report.requested));
  const share = (count: number) => (moduleId === undefined ? ` in ${count} of ${total}` : "");
  if (found > 0) return { kind: "findings", text: `Findings${share(found)}` };
  if (failed > 0) return { kind: "failed", text: `Failed${share(failed)}` };
  return { kind: "nothingFound", text: "Nothing found" };
}

// The result of one analysis: the newest of each module in its reports, which are listed newest first; a cancelled
// newest run shows as such. With a module id, the result of that module only.
export function lastResult(reports: Report[], moduleId: string | undefined, hint: string, now: number): AnalysisState {
  const newest = reports[0];
  if (!newest) return { kind: "notRun", text: `Not run · ${hint}`, outdated: false };
  if (moduleId === undefined && newest.cancelled) {
    const text = `Cancelled · ${newest.modules.length} of ${newest.requested} finished`;
    return { kind: "cancelled", text, outdated: newest.outdated };
  }
  const results = newestResults(reports).filter((r) => moduleId === undefined || r.moduleId === moduleId);
  const { kind, text } = outcome(results, moduleId);
  const outdated = results.some((r) => r.report.outdated);
  const dated = !outdated && (kind === "findings" || kind === "nothingFound");
  return { kind, text: dated ? `${text} · ${age(newest.createdAt, now)}` : text, outdated };
}
