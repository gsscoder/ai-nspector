import type { ModuleReport, Report } from "@/types";

// Findings win over failures, and failures over nothing found.
const STATUS_RANK: Record<ModuleReport["status"], number> = { done: 2, failed: 1, nothingFound: 0 };

export interface ModuleResult {
  status: ModuleReport["status"];
  reportId: string; // of the report that supplied the status
}

// By module id, over all analyses in the reports, which are listed newest first. The newest result of each analysis
// counts; of equal results the newest one. A report older than the modules describes other modules.
export function moduleResults(reports: Report[], modulesGeneratedAt: string): Map<string, ModuleResult> {
  const current = reports.filter(
    (r) => r.kind === "modules" && Date.parse(r.createdAt) > Date.parse(modulesGeneratedAt),
  );
  const counted = new Set<string>(); // analysis and module
  const results = new Map<string, ModuleResult>();
  for (const report of current) {
    for (const { moduleId, status } of report.modules) {
      const key = `${report.analysis}\u0000${moduleId}`;
      if (counted.has(key)) continue;
      counted.add(key);
      const best = results.get(moduleId);
      if (!best || STATUS_RANK[status] > STATUS_RANK[best.status]) results.set(moduleId, { status, reportId: report.id });
    }
  }
  return results;
}
