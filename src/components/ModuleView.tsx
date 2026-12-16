import { useEffect, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import AnalyzeMenu from "@/components/AnalyzeMenu";
import CodeView from "@/components/CodeView";
import ModuleFileList from "@/components/ModuleFileList";
import ProjectReportView from "@/components/ProjectReportView";
import { createProjectAgentPrompt, listAnalyses, openInEditor, startProjectAnalysis } from "@/api";
import { runOperation, useOperationBusy, useOperationRunning } from "@/lib/operations";
import { reportSummary, splitPath } from "@/lib/project";
import type { AnalysisInfo, Module, OverviewInfo, ProjectReport } from "@/types";

export default function ModuleView({
  repoRoot,
  repoName,
  projectId,
  projectName,
  module,
  overview,
  onCreateOverview,
  selectedFile,
  onSelectFile,
}: {
  repoRoot: string;
  repoName: string;
  projectId: string;
  projectName: string;
  module: Module;
  overview: OverviewInfo | null | undefined;
  onCreateOverview: () => void;
  selectedFile: string | undefined; // unknown paths select the first file
  onSelectFile: (path: string) => void;
}) {
  // Primary files first, then secondary.
  const files = [...module.files].sort((a, b) => Number(b.primary) - Number(a.primary));
  const selected = files.find((f) => f.path === selectedFile)?.path ?? files[0]?.path;
  // Files the module analysis sends to the LLM.
  const [checked, setChecked] = useState<Set<string>>(() => new Set(files.map((f) => f.path)));
  const [openError, setOpenError] = useState<string | null>(null);
  const [analyses, setAnalyses] = useState<AnalysisInfo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [result, setResult] = useState<{ report: ProjectReport | null; view: "code" | "report"; unread: boolean }>({
    report: null,
    view: "code",
    unread: false,
  });
  const { report, view, unread } = result;
  const analysisBusy = useOperationBusy(`analysis:${repoRoot}:${projectId}`);
  // Of the last run that was not cancelled; a cancelled run replaces the report but not this.
  const [lastRunSecs, setLastRunSecs] = useState<number>();
  const modulesRunning = useOperationRunning(`modules:${repoRoot}:${projectId}`);

  useEffect(() => {
    let stale = false;
    listAnalyses()
      .then((list) => !stale && setAnalyses(list))
      .catch((e) => !stale && setLoadError(String(e)));
    return () => {
      stale = true;
    };
  }, []);

  function showView(next: "code" | "report") {
    setResult((r) => ({ ...r, view: next, unread: false }));
  }

  function selectFile(path: string) {
    onSelectFile(path);
    setOpenError(null);
    setFilesOpen(false);
  }

  function analysisName(id: string) {
    return analyses.find((a) => a.id === id)?.name ?? id;
  }

  async function run(analysisId: string) {
    let made: ProjectReport | null = null; // the report of this run; its task opens no other
    const answer = await runOperation(
      {
        title: `${analysisName(analysisId)} analysis of module ${module.name} in ${projectName}`,
        repoRoot,
        repoName,
        key: `analysis:${repoRoot}:${projectId}`,
        projectId,
        moduleId: module.id,
        kind: "findings",
        lastDurationSecs: lastRunSecs,
        onOpen: () => setResult((r) => (made && r.report === made ? { ...r, view: "report", unread: false } : r)),
      },
      (opId) => startProjectAnalysis(repoRoot, projectId, analysisId, [module.id], opId, [...checked]),
      {
        summary: (r) => reportSummary(r, 1),
        cancelled: (r) => r.cancelled,
        onCreateOverview: overview === null ? onCreateOverview : undefined,
      },
    );
    made = answer;
    if (answer && !answer.cancelled) setLastRunSecs(answer.durationSecs);
    if (answer && answer.modules.length > 0) setResult((r) => ({ ...r, report: answer, unread: r.view === "code" }));
  }

  const fileList = (
    <ModuleFileList
      files={files}
      selected={selected}
      checked={checked}
      disabled={analysisBusy}
      onCheck={setChecked}
      onSelect={selectFile}
    />
  );
  const selectedPath = selected ? splitPath(selected) : null;

  return (
    <div className="@container flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 grow basis-64">
          <h2 className="text-xl leading-snug font-semibold tracking-tight">{module.name}</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">{module.purpose}</p>
        </div>
        <AnalyzeMenu
          analyses={analyses}
          label={`Analyze ${checked.size} ${checked.size === 1 ? "file" : "files"}`}
          disabled={checked.size === 0 || modulesRunning}
          overviewMissing={overview === null}
          operationKey={`analysis:${repoRoot}:${projectId}`}
          moduleId={module.id}
          onRun={run}
        />
      </div>
      {loadError && (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      )}
      <div role="group" aria-label="Module view" className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5">
        <Button
          type="button"
          size="sm"
          variant={view === "code" ? "secondary" : "ghost"}
          className={view === "code" ? "" : "text-muted-foreground"}
          aria-pressed={view === "code"}
          data-focus-id="view:code"
          onClick={() => showView("code")}
        >
          Code
        </Button>
        <Button
          type="button"
          size="sm"
          variant={view === "report" ? "secondary" : "ghost"}
          className={view === "report" ? "" : "text-muted-foreground"}
          aria-pressed={view === "report"}
          disabled={!report}
          onClick={() => showView("report")}
        >
          Report
          {unread && view === "code" && (
            <>
              <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
              <span className="sr-only">new</span>
            </>
          )}
        </Button>
      </div>
      <div hidden={view !== "code"} className="relative min-h-96 flex-1">
        <div className="absolute inset-0 flex flex-col">
          <section className="flex min-h-0 flex-1 overflow-hidden rounded-xl border bg-card">
            <div className="hidden w-64 shrink-0 flex-col border-r @3xl:flex">{fileList}</div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {selected && selectedPath ? (
                <>
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b py-1.5 pr-1.5 pl-2">
                    <Popover.Root open={filesOpen} onOpenChange={setFilesOpen} modal={false}>
                      <Popover.Trigger
                        render={
                          <Button
                            variant="ghost"
                            size="sm"
                            className="min-w-0 shrink @3xl:hidden"
                            title={selected}
                          />
                        }
                      >
                        <span className="truncate">{selectedPath.name}</span>
                        <span className="truncate text-muted-foreground">{selectedPath.dir}</span>
                        <span className="shrink-0 text-muted-foreground">
                          {files.length} {files.length === 1 ? "file" : "files"}
                        </span>
                        <ChevronDown />
                      </Popover.Trigger>
                      <Popover.Portal>
                        <Popover.Positioner className="isolate z-50 outline-none" align="start" side="bottom" sideOffset={4}>
                          <Popover.Popup
                            aria-label="Files"
                            className="z-50 flex max-h-(--available-height) w-80 max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
                          >
                            {fileList}
                          </Popover.Popup>
                        </Popover.Positioner>
                      </Popover.Portal>
                    </Popover.Root>
                    <span
                      className="hidden min-w-0 flex-1 truncate pl-2 font-mono text-xs text-muted-foreground @3xl:block"
                      title={selected}
                    >
                      {selected}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="shrink-0 text-muted-foreground"
                      aria-label="Open in editor"
                      title="Open in editor"
                      onClick={() =>
                        openInEditor(repoRoot, selected).then(
                          () => setOpenError(null),
                          (e) => setOpenError(`Cannot open the file: ${String(e)}`),
                        )
                      }
                    >
                      <ExternalLink />
                      <span className="hidden @3xl:inline">Open in editor</span>
                    </Button>
                  </div>
                  {openError && (
                    <p role="alert" className="shrink-0 border-b px-4 py-2 text-sm text-destructive">
                      {openError}
                    </p>
                  )}
                  <CodeView repoPath={repoRoot} path={selected} />
                </>
              ) : (
                <p className="p-4 text-sm text-muted-foreground">This module has no files.</p>
              )}
            </div>
          </section>
        </div>
      </div>
      <div hidden={view !== "report"} className="relative min-h-96 flex-1">
        <div className="absolute inset-0 flex flex-col">
          {report && (
            <ProjectReportView
              key={report.createdAt}
              report={report}
              analysisName={analysisName(report.analysis)}
              requested={1}
              promptTask={{
                title: `Writing agent prompt for ${analysisName(report.analysis)} in ${projectName}`,
                repoRoot,
                repoName,
                key: `agent-prompt:${repoRoot}:${projectId}:${module.id}`,
                projectId,
                moduleId: module.id,
              }}
              createPrompt={(findings, opId) => createProjectAgentPrompt(repoRoot, projectId, findings, opId)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
