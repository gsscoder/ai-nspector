import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import AnalysisPanel from "@/components/AnalysisPanel";
import CodeView from "@/components/CodeView";
import ProjectReportView from "@/components/ProjectReportView";
import { createProjectAgentPrompt, listAnalyses, openInEditor, startProjectAnalysis } from "@/api";
import { runOperation, useOperationRunning } from "@/lib/operations";
import { reportSummary, splitPath } from "@/lib/project";
import type { AnalysisInfo, Module, OverviewInfo, ProjectReport } from "@/types";

export default function ModuleView({
  repoRoot,
  repoName,
  projectId,
  projectName,
  module,
  overview,
  selectedFile,
  onSelectFile,
}: {
  repoRoot: string;
  repoName: string;
  projectId: string;
  projectName: string;
  module: Module;
  overview: OverviewInfo | null | undefined;
  selectedFile: string | undefined; // unknown paths select the first file
  onSelectFile: (path: string) => void;
}) {
  // Primary files first, then secondary.
  const files = [...module.files].sort((a, b) => Number(b.primary) - Number(a.primary));
  const selected = files.find((f) => f.path === selectedFile)?.path ?? files[0]?.path;
  // Files the module analysis sends to the LLM.
  const [checked, setChecked] = useState<Set<string>>(() => new Set(files.map((f) => f.path)));
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [analyses, setAnalyses] = useState<AnalysisInfo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [report, setReport] = useState<ProjectReport | null>(null);
  const running = useOperationRunning(`analysis:${repoRoot}:${projectId}`);

  useEffect(() => {
    let stale = false;
    listAnalyses()
      .then((list) => !stale && setAnalyses(list))
      .catch((e) => !stale && setLoadError(String(e)));
    return () => {
      stale = true;
    };
  }, []);

  function check(paths: Set<string>) {
    setChecked(paths);
    setSelectionError(null);
  }

  function toggle(path: string) {
    const next = new Set(checked);
    if (!next.delete(path)) next.add(path);
    check(next);
  }

  async function run(analysisId: string) {
    if (checked.size === 0) {
      setSelectionError("Select at least one file to analyze.");
      return;
    }
    const analysisName = analyses.find((a) => a.id === analysisId)?.name ?? analysisId;
    const result = await runOperation(
      {
        title: `${analysisName} analysis of module ${module.name} in ${projectName}`,
        repoRoot,
        repoName,
        key: `analysis:${repoRoot}:${projectId}`,
        projectId,
        moduleId: module.id,
        kind: "findings",
        lastDurationSecs: report && !report.cancelled ? report.durationSecs : undefined,
      },
      (opId) => startProjectAnalysis(repoRoot, projectId, analysisId, [module.id], opId, [...checked]),
      { summary: (r) => reportSummary(r, 1), cancelled: (r) => r.cancelled },
    );
    if (result) setReport(result);
  }

  const error = selectionError ?? loadError;

  return (
    <div className="flex min-h-0 flex-1 gap-6">
      <aside className="w-72 shrink-0 overflow-y-auto">
        <h2 className="text-xl leading-snug font-semibold tracking-tight">{module.name}</h2>
        <p className="mt-1.5 mb-4 text-sm text-muted-foreground">{module.purpose}</p>
        <div className="mb-2 flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={running}
            onClick={() => check(new Set(files.map((f) => f.path)))}
          >
            Select all
          </Button>
          <Button variant="outline" size="sm" disabled={running} onClick={() => setChecked(new Set())}>
            None
          </Button>
        </div>
        <ul className="flex flex-col gap-0.5">
          {files.map((f) => {
            const { name, dir } = splitPath(f.path);
            return (
              <li key={f.path} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="shrink-0 accent-primary"
                  aria-label={`Include ${f.path} in the analysis`}
                  checked={checked.has(f.path)}
                  disabled={running}
                  onChange={() => toggle(f.path)}
                />
                <button
                  className={`min-w-0 flex-1 rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 ${f.path === selected ? "bg-muted" : "hover:bg-muted/50"}`}
                  title={f.path}
                  data-focus-id={`file:${f.path}`}
                  aria-current={f.path === selected ? "true" : undefined}
                  onClick={() => {
                    onSelectFile(f.path);
                    setOpenError(null);
                  }}
                >
                  <div className="flex items-center gap-2">
                    <span className="truncate">{name}</span>
                    {!f.primary && (
                      <span className="shrink-0 rounded border px-1 text-[10px] leading-4 text-muted-foreground">secondary</span>
                    )}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{dir}</div>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6">
        <div className="flex min-h-0 flex-1 gap-6">
          <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
            {selected ? (
              <>
                <div className="flex shrink-0 items-center justify-between gap-2 border-b py-1.5 pr-1.5 pl-4">
                  <span className="truncate font-mono text-xs text-muted-foreground" title={selected}>
                    {selected}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground"
                    onClick={() =>
                      openInEditor(repoRoot, selected).then(
                        () => setOpenError(null),
                        (e) => setOpenError(`Cannot open the file: ${String(e)}`),
                      )
                    }
                  >
                    <ExternalLink />
                    Open in editor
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
          </section>
          <AnalysisPanel
            analyses={analyses}
            overviewMissing={overview === null}
            running={running}
            onRun={run}
          />
        </div>
        {error && (
          <div className="flex shrink-0 flex-col gap-2 rounded-xl border bg-card p-3">
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          </div>
        )}
        {report && (
          <ProjectReportView
            key={report.createdAt}
            report={report}
            analysisName={analyses.find((a) => a.id === report.analysis)?.name ?? report.analysis}
            requested={1}
            promptTask={{
              title: `Writing agent prompt for ${analyses.find((a) => a.id === report.analysis)?.name ?? report.analysis} in ${projectName}`,
              repoRoot,
              repoName,
              key: `agent-prompt:${repoRoot}:${projectId}:${module.id}`,
              projectId,
              moduleId: module.id,
            }}
            createPrompt={(findings, opId) => createProjectAgentPrompt(repoRoot, projectId, findings, opId)}
            onClose={() => setReport(null)}
          />
        )}
      </div>
    </div>
  );
}
