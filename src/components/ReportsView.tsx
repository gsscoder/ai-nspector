import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, FileText, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import AgentPromptPanel from "@/components/AgentPromptPanel";
import ConfirmDialog from "@/components/ConfirmDialog";
import ReportFindings from "@/components/ReportFindings";
import { countLabel, WARNING_CHIP } from "@/lib/project";
import {
  removeReport,
  scopedReports,
  useReportDeleted,
  useReports,
  type ReportScope,
  type ReportSelection,
  type ReportTab,
} from "@/lib/reports";
import type { AnalysisInfo, Report } from "@/types";

const TABS: { value: ReportTab; label: string }[] = [
  { value: "findings", label: "Findings" },
  { value: "prompt", label: "Agent prompt" },
];

const CHANGED_LABEL = "Changed outside the app";

const analysisName = (report: Report, analyses: AnalysisInfo[]) =>
  report.kind === "flow" ? "Prompt review" : (analyses.find((a) => a.id === report.analysis)?.name ?? report.analysis);

function reportLabel(report: Report, analyses: AnalysisInfo[]) {
  const date = new Date(report.createdAt).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const scope =
    report.kind === "flow" || report.modules.length === 1
      ? report.modules[0]?.moduleName
      : countLabel(report.modules.length, "module");
  return `${analysisName(report, analyses)} · ${date} · ${scope}`;
}

// The content of a Reports tab button.
export function ReportsTabLabel({ count, unread }: { count: number; unread: boolean }) {
  return (
    <>
      Reports
      {count > 0 && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
      {unread && (
        <>
          <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
          <span className="sr-only">new</span>
        </>
      )}
    </>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center">
      <FileText className="size-6 text-muted-foreground/60" />
      {children}
    </div>
  );
}

// The saved reports of a project, module or flow: picker, findings and agent prompt. It fills its parent.
export default function ReportsView({
  repoRoot,
  repoName,
  projectId,
  projectName,
  scope,
  analyses,
  selection: given,
  onSelect,
}: {
  repoRoot: string;
  repoName: string;
  projectId: string;
  projectName: string;
  scope: ReportScope;
  analyses: AnalysisInfo[];
  selection: ReportSelection;
  onSelect: (selection: ReportSelection) => void;
}) {
  const { list, error } = useReports(repoRoot, projectId);
  const [confirming, setConfirming] = useState<string | null>(null); // id of the report to delete
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [chosenAnalysis, setChosenAnalysis] = useState<string>(); // of the filter; unset lists all
  // a report deleted in the app, in any view, is no selection anymore
  const gone = useReportDeleted(repoRoot, projectId, given.reportId);
  const selection: ReportSelection = gone ? { tab: given.tab } : given;
  const scoped = scopedReports(list, scope);
  const { reportId, moduleId, tab } = selection;
  // the content of a changed file is unknown, so only the project view can list it
  const changedFiles = scope.kind === "project" ? (list?.changed ?? []) : [];
  const filterOptions = new Map(scoped.map((r) => [r.analysis, analysisName(r, analyses)]));
  // A task or a badge can select a report outside the filter; the choice ends then, so it never hides that report.
  const wanted = scoped.find((r) => r.id === reportId);
  const selectsOther = wanted ? wanted.analysis !== chosenAnalysis : changedFiles.some((id) => id === reportId);
  if (chosenAnalysis !== undefined && selectsOther) setChosenAnalysis(undefined);
  // without the select the user could not clear a filter
  const filter = filterOptions.size > 1 && filterOptions.has(chosenAnalysis ?? "") ? chosenAnalysis : undefined;
  const reports = filter === undefined ? scoped : scoped.filter((r) => r.analysis === filter);
  const changed = filter === undefined ? changedFiles : [];
  const candidateId = reportId ?? reports[0]?.id ?? changed[0]; // no other report replaces a wanted one
  const report = reports.find((r) => r.id === candidateId);
  // a report or a changed file; undefined when the wanted one is gone or there is none
  const shownId = report?.id ?? changed.find((id) => id === candidateId);
  const homeModuleId = scope.kind === "module" ? scope.moduleId : undefined;
  const pick = (reportId: string) => onSelect({ reportId, tab: selection.tab });

  function chooseAnalysis(analysisId: string) {
    const newest = scoped.find((r) => r.analysis === analysisId); // none for the "All analyses" value
    setChosenAnalysis(newest?.analysis);
    if (newest) pick(newest.id);
  }

  // pins what shows, so a newer report does not replace it under the user
  useEffect(() => {
    if (reportId === undefined && shownId !== undefined) onSelect({ reportId: shownId, moduleId, tab });
  }, [reportId, moduleId, tab, shownId, onSelect]);

  async function remove(reportId: string) {
    setDeleteError(null);
    try {
      await removeReport({ repoRoot, projectId, reportId });
    } catch (e) {
      setDeleteError(`Cannot delete the report: ${String(e)}`);
    }
  }

  const alerts = [error, deleteError]
    .filter((message) => message !== null)
    .map((message) => (
      <p key={message} role="alert" className="px-4 py-2 text-sm text-destructive">
        {message}
      </p>
    ));

  if (shownId === undefined) {
    return (
      <>
        {alerts}
        {list === null ? (
          error === null && <p className="text-sm text-muted-foreground">Loading…</p>
        ) : reportId !== undefined ? (
          <EmptyState>
            <p role="status" className="text-sm text-muted-foreground">
              The requested report is not available. It was deleted or changed outside the app.
            </p>
            <Button variant="outline" size="sm" onClick={() => onSelect({ tab: selection.tab })}>
              {reports.length + changed.length > 0 ? "Show newest report" : "Dismiss"}
            </Button>
          </EmptyState>
        ) : (
          <EmptyState>
            <p className="text-sm text-muted-foreground">No reports yet. Run an analysis to create one.</p>
          </EmptyState>
        )}
      </>
    );
  }

  return (
    <section
      className={`flex min-h-0 flex-1 flex-col rounded-xl border bg-card ${report && report.modules.length > 1 ? "@container" : ""}`}
    >
      <div className="flex flex-wrap items-center gap-2 px-1.5 py-1.5">
        {filterOptions.size > 1 && (
          <select
            aria-label="Filter by analysis"
            className="field h-7 w-auto max-w-full"
            value={filter ?? ""}
            onChange={(e) => chooseAnalysis(e.target.value)}
          >
            <option value="">All analyses</option>
            {[...filterOptions].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="min-w-0 shrink" />}>
            <span className="truncate">{report ? reportLabel(report, analyses) : CHANGED_LABEL}</span>
            <ChevronDown className="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-auto min-w-64">
            {reports.map((r) => (
              <DropdownMenuCheckboxItem key={r.id} checked={r.id === shownId} onCheckedChange={() => pick(r.id)}>
                {reportLabel(r, analyses)}
                {r.outdated && <span className={`ml-auto ${WARNING_CHIP}`}>Outdated</span>}
              </DropdownMenuCheckboxItem>
            ))}
            {changed.map((id) => (
              <DropdownMenuCheckboxItem key={id} checked={id === shownId} onCheckedChange={() => pick(id)}>
                {CHANGED_LABEL}
                <span className="ml-auto pl-6 text-xs text-muted-foreground">{id}</span>
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {report && <span className="truncate text-xs text-muted-foreground">{report.model}</span>}
        {report?.cancelled && (
          <span className={`shrink-0 ${WARNING_CHIP}`}>
            Cancelled: {report.modules.length} of {report.requested} modules finished
          </span>
        )}
        {report?.outdated && <span className={`shrink-0 ${WARNING_CHIP}`}>Outdated</span>}
        {report && report.saveError !== null && <span className={`shrink-0 ${WARNING_CHIP}`}>Not saved</span>}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto text-muted-foreground"
          onClick={() => setConfirming(shownId)}
        >
          <Trash2 />
          Delete
        </Button>
      </div>
      {alerts}
      {report && report.saveError !== null && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          This report is not saved and is lost when the app closes. {report.saveError}
        </p>
      )}
      {report ? (
        <>
          <div role="group" aria-label="Report view" className="flex gap-0.5 px-1.5 pb-1.5">
            {TABS.map(({ value, label }) => (
              <Button
                key={value}
                variant={selection.tab === value ? "secondary" : "ghost"}
                size="xs"
                className={selection.tab === value ? "" : "text-muted-foreground"}
                aria-pressed={selection.tab === value}
                onClick={() => onSelect({ ...selection, reportId: report.id, tab: value })}
              >
                {label}
              </Button>
            ))}
          </div>
          {selection.tab === "findings" ? (
            <ReportFindings
              key={report.id}
              report={report}
              selectedId={selection.moduleId ?? homeModuleId}
              onSelect={(moduleId) => onSelect({ ...selection, reportId: report.id, moduleId })}
            />
          ) : (
            <>
              {scope.kind === "module" && report.modules.length > 1 && (
                <p className="border-t px-4 py-2 text-xs text-muted-foreground">
                  This prompt covers the full report of {report.modules.length} modules.
                </p>
              )}
              <AgentPromptPanel
                key={report.id}
                repoRoot={repoRoot}
                report={report}
                task={{
                  title:
                    report.kind === "flow"
                      ? `Writing agent prompt for flow ${report.modules[0]?.moduleName} in ${projectName}`
                      : `Writing agent prompt for ${analysisName(report, analyses)} in ${projectName}`,
                  repoRoot,
                  repoName,
                  projectId,
                  moduleId: homeModuleId,
                }}
              />
            </>
          )}
        </>
      ) : (
        <p className="border-t p-4 text-sm text-muted-foreground">
          This report file changed outside the app, so its content is not shown. You can only delete it.
        </p>
      )}
      {confirming !== null && (
        <ConfirmDialog
          title="Delete report?"
          description="The report and its agent prompt are deleted. You cannot undo this."
          action="Delete"
          onConfirm={() => remove(confirming)}
          onClose={() => setConfirming(null)}
        />
      )}
    </section>
  );
}
