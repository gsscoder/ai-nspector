import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import AnalysisFilterButton from "@/components/AnalysisFilterButton";
import AnalyzeButton from "@/components/AnalyzeButton";
import CodeView, { type LineJump } from "@/components/CodeView";
import DiffView from "@/components/DiffView";
import FileMetrics, { type MetricsState } from "@/components/FileMetrics";
import FileReader from "@/components/FileReader";
import ModuleFileList, { type FileSort } from "@/components/ModuleFileList";
import ReportsView, { ReportsTabLabel } from "@/components/ReportsView";
import { AnalysisCatalogContext } from "@/lib/analyses";
import { analysisKey, checkedPaths } from "@/lib/analysisRun";
import { useFsReload, type FsChanges } from "@/lib/fsChanges";
import { useOperationBusy } from "@/lib/operations";
import { filesLabel } from "@/lib/project";
import {
  clearReportRequest,
  filterReports,
  filterSelection,
  loadReports,
  scopedReports,
  useNewReport,
  useReportRequest,
  useReports,
  type ReportScope,
  type ReportSelection,
} from "@/lib/reports";
import type { ChangedFile, Module } from "@/types";

export default function ModuleView({
  repoRoot,
  commit,
  changes,
  repoName,
  projectId,
  projectName,
  module,
  selectedFile,
  onSelectFile,
  checkedFiles,
  onCheckFiles,
  metrics,
  analysisFilter,
  onClearFilter,
  visible,
  fs,
}: {
  repoRoot: string;
  commit: string | null;
  changes: Map<string, ChangedFile>; // by path; empty without git or changes
  repoName: string;
  projectId: string;
  projectName: string;
  module: Module;
  selectedFile: string | undefined; // unknown paths select the first file
  onSelectFile: (path: string) => void;
  checkedFiles: Set<string> | undefined; // files the analysis sends to the LLM; undefined means all
  onCheckFiles: (paths: Set<string>) => void;
  metrics: MetricsState; // of the project files; RepoScreen loads it once for all module views
  analysisFilter: string | undefined; // limits the reports to this analysis
  onClearFilter: () => void;
  visible: boolean; // the shown module; a hidden view reloads its code when it shows
  fs: FsChanges;
}) {
  // Primary files first, then secondary.
  const files = [...module.files].sort((a, b) => Number(b.primary) - Number(a.primary));
  const selected = files.find((f) => f.path === selectedFile)?.path ?? files[0]?.path;
  const checked = checkedPaths(files, checkedFiles);
  const { analyses, error: analysesError } = useContext(AnalysisCatalogContext);
  const [view, setView] = useState<"code" | "reports">("code");
  const viewGroup = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState<FileSort>("default");
  // Holds the path, so a jump does not apply to another file. A new object scrolls again.
  const [jump, setJump] = useState<(LineJump & { path: string }) | null>(null);
  const [selection, setSelection] = useState<ReportSelection>({ tab: "findings" });
  const scope: ReportScope = { kind: "module", moduleId: module.id };
  const { list } = useReports(repoRoot, projectId);
  const reports = scopedReports(filterReports(list, analysisFilter), scope);
  const selectedReport = filterSelection(list, analysisFilter, selection);
  const request = useReportRequest(repoRoot, projectId);
  const unread = useNewReport({
    repoRoot,
    projectId,
    scope,
    reports,
    shown: view === "reports",
    visible,
    selection: selectedReport,
    setSelection,
  });
  const analysisBusy = useOperationBusy(analysisKey(repoRoot, projectId));
  const reportsShown = visible && view === "reports";
  const reportsReload = useFsReload(fs, "", reportsShown);

  // The reports can be outdated by a change since their last load: load them when the tab shows.
  useEffect(() => {
    if (reportsShown) void loadReports(repoRoot, projectId);
  }, [repoRoot, projectId, reportsShown, reportsReload]);

  // The line belongs to the text of one commit.
  useEffect(() => setJump(null), [commit]);

  useEffect(() => {
    if (request?.moduleId !== module.id) return;
    // the filter must not hide the requested report
    const requested = list?.reports.find((r) => r.id === request.reportId);
    if (analysisFilter !== undefined && requested?.analysis !== analysisFilter) onClearFilter();
    setSelection(request);
    setView("reports");
    clearReportRequest(repoRoot, projectId);
  }, [request, module.id, list, analysisFilter, onClearFilter, repoRoot, projectId]);

  function selectFile(path: string) {
    onSelectFile(path);
    setJump(null);
  }

  function clearFilter() {
    onClearFilter();
    // the button unmounts
    viewGroup.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 grow basis-64">
          <h2 className="text-xl leading-snug font-semibold tracking-tight">{module.name}</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">{module.purpose}</p>
        </div>
        <AnalyzeButton label={`Analyze ${filesLabel(checked.size)}`} />
      </div>
      {analysesError && (
        <p role="alert" className="text-sm text-destructive">
          {analysesError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div
          ref={viewGroup}
          role="group"
          aria-label="Module view"
          className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5"
        >
          <Button
            type="button"
            size="sm"
            variant={view === "code" ? "secondary" : "ghost"}
            className={view === "code" ? "" : "text-muted-foreground"}
            aria-pressed={view === "code"}
            data-focus-id="view:code"
            onClick={() => setView("code")}
          >
            Code
          </Button>
          <Button
            type="button"
            size="sm"
            variant={view === "reports" ? "secondary" : "ghost"}
            className={view === "reports" ? "" : "text-muted-foreground"}
            aria-pressed={view === "reports"}
            onClick={() => setView("reports")}
          >
            <ReportsTabLabel count={reports.length} unread={unread} />
          </Button>
        </div>
        {analysisFilter !== undefined && <AnalysisFilterButton analysisId={analysisFilter} onClear={clearFilter} />}
      </div>
      <div hidden={view !== "code"} className="relative min-h-96 flex-1">
        <div className="absolute inset-0 flex flex-col">
          <FileReader
            repoRoot={repoRoot}
            path={selected}
            change={selected === undefined ? undefined : changes.get(selected)}
            fileCount={files.length}
            emptyText="This module has no files."
            onSelect={selectFile}
            list={(select) => (
              <ModuleFileList
                files={files}
                selected={selected}
                checked={checked}
                disabled={analysisBusy}
                changes={changes}
                metrics={metrics}
                sort={sort}
                onSort={setSort}
                onCheck={onCheckFiles}
                onSelect={select}
              />
            )}
            strip={({ select, showSource }) =>
              selected && (
                <FileMetrics
                  path={selected}
                  state={metrics}
                  moduleFiles={new Set(files.map((f) => f.path))}
                  onJump={(line) => {
                    showSource();
                    setJump({ path: selected, line });
                  }}
                  onSelect={select}
                />
              )
            }
          >
            {(diff) =>
              diff ? (
                <DiffView repoRoot={repoRoot} file={diff} />
              ) : (
                selected && (
                  <CodeView
                    repoPath={repoRoot}
                    path={selected}
                    jump={jump?.path === selected ? jump : undefined}
                    commit={commit}
                    visible={visible && view === "code"}
                    fs={fs}
                  />
                )
              )
            }
          </FileReader>
        </div>
      </div>
      {view === "reports" && (
        <div className="relative min-h-96 flex-1">
          <div className="absolute inset-0 flex flex-col">
            <ReportsView
              repoRoot={repoRoot}
              repoName={repoName}
              projectId={projectId}
              projectName={projectName}
              scope={scope}
              analyses={analyses}
              analysisFilter={analysisFilter}
              selection={selectedReport}
              onSelect={setSelection}
            />
          </div>
        </div>
      )}
    </div>
  );
}
