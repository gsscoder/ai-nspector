import { Fragment, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import AgentPromptDialog from "@/components/AgentPromptDialog";
import LlmHint from "@/components/LlmHint";
import Markdown from "@/components/Markdown";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { STATUS_BADGE } from "@/lib/project";
import { runOperation, useOperationRunning, type TaskMeta } from "@/lib/operations";
import type { ModuleReport, ProjectReport } from "@/types";

function ModuleBody({ module }: { module: ModuleReport }) {
  switch (module.status) {
    case "done":
      return <Markdown text={module.text} className="text-sm leading-relaxed" />;
    case "nothingFound":
      return <p className="text-sm text-muted-foreground">No findings</p>;
    case "failed":
      return (
        <p role="alert" className="text-sm text-destructive">
          {module.error}
        </p>
      );
  }
}

// Header, scrolling body, footer with the agent prompt.
export default function ProjectReportView({
  report,
  analysisName,
  requested,
  promptTask,
  createPrompt,
  onClose,
  selectedId,
  onSelect,
  active = true,
}: {
  report: ProjectReport;
  analysisName: string;
  requested: number; // modules the run was asked to analyze
  promptTask: Omit<TaskMeta, "onOpen">; // the agent prompt task; its key is the busy slot of the create button
  createPrompt: (findings: { moduleId: string; text: string }[], opId: number) => Promise<string>;
  onClose?: () => void; // without it the report fills its parent and stays open
  selectedId?: string; // controlled selection; without it the report keeps its own
  onSelect?: (id: string) => void;
  active?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [agentPrompt, setAgentPrompt] = useState<string | null>(null); // kept while the dialog is closed
  const [promptOpen, setPromptOpen] = useState(false);
  const creating = useOperationRunning(promptTask.key);
  const llmBlocked = useLlmBlocked();
  const [localId, setLocalId] = useState<string>();
  const selectedRow = useRef<HTMLButtonElement>(null);
  const wantedId = selectedId ?? localId;
  const shown =
    report.modules.find((m) => m.moduleId === wantedId) ??
    report.modules.find((m) => m.status === "done") ??
    report.modules[0];
  const shownId = shown?.moduleId;
  const findings = report.modules.filter((m) => m.status === "done").map((m) => ({ moduleId: m.moduleId, text: m.text }));

  useEffect(() => {
    if (active) selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [shownId, active]);

  function select(id: string) {
    setLocalId(id);
    onSelect?.(id);
  }

  async function createAgentPrompt() {
    setPromptOpen(false);
    const text = await runOperation({ ...promptTask, onOpen: () => setPromptOpen(true) }, (opId) =>
      createPrompt(findings, opId),
    );
    if (text !== null) setAgentPrompt(text);
  }

  return (
    <section
      className={`flex flex-col rounded-xl border bg-card ${report.modules.length > 1 ? "@container " : ""}${onClose ? `shrink-0 ${open ? "h-[40vh]" : ""}` : "min-h-0 flex-1"}`}
    >
      <div className="flex items-center gap-2 px-1.5 py-1.5">
        {onClose ? (
          <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <ChevronDown /> : <ChevronRight />}
            {analysisName}
          </Button>
        ) : (
          <span className="shrink-0 px-2 py-1 text-sm font-medium">{analysisName}</span>
        )}
        <span className="truncate text-xs text-muted-foreground">
          {new Date(report.createdAt).toLocaleString()} · {report.model}
        </span>
        {report.cancelled && (
          <span className="shrink-0 rounded-md bg-amber-500/15 px-2 py-0.5 text-xs text-amber-800 dark:text-amber-300">
            Cancelled: {report.modules.length} of {requested} modules finished
          </span>
        )}
        {onClose && (
          <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={onClose}>
            <X />
            Close
          </Button>
        )}
      </div>
      {open && (
        <>
          {report.modules.length > 1 ? (
            <div className="flex min-h-0 flex-1 flex-col border-t @xl:flex-row">
              <ul className="flex max-h-40 shrink-0 flex-col gap-0.5 overflow-y-auto border-b p-1 @xl:max-h-none @xl:w-64 @xl:border-r @xl:border-b-0">
                {report.modules.map((m) => {
                  const selected = m.moduleId === shownId;
                  return (
                    <li key={m.moduleId}>
                      <button
                        ref={selected ? selectedRow : undefined}
                        type="button"
                        aria-current={selected}
                        onClick={() => select(m.moduleId)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 ${selected ? "bg-foreground/10" : ""}`}
                      >
                        <span className="min-w-0 flex-1 truncate" title={m.moduleName}>
                          {m.moduleName}
                        </span>
                        <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs ${STATUS_BADGE[m.status].className}`}>
                          {STATUS_BADGE[m.status].label}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {shown && (
                <article key={shown.moduleId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-4">
                  <h4 className="font-medium">{shown.moduleName}</h4>
                  <ModuleBody module={shown} />
                </article>
              )}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto border-t p-4">
              {report.modules.map((m) => (
                <Fragment key={m.moduleId}>
                  <div className="flex items-center gap-2 rounded-md px-2 py-1 text-sm">
                    <span className="min-w-0 flex-1 truncate">{m.moduleName}</span>
                    <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs ${STATUS_BADGE[m.status].className}`}>
                      {STATUS_BADGE[m.status].label}
                    </span>
                  </div>
                  <article className="flex flex-col gap-2">
                    <h4 className="font-medium">{m.moduleName}</h4>
                    <ModuleBody module={m} />
                  </article>
                </Fragment>
              ))}
            </div>
          )}
          <LlmHint className="px-4 pb-2" />
          <div className="flex items-center justify-end gap-2 border-t p-3">
            {findings.length === 0 && <span className="text-xs text-muted-foreground">No findings to act on</span>}
            <Button
              variant="outline"
              disabled={creating || (agentPrompt === null && (findings.length === 0 || llmBlocked))}
              onClick={() => (agentPrompt === null ? createAgentPrompt() : setPromptOpen(true))}
            >
              {creating ? <span className="spinner" /> : <Sparkles />}
              {creating ? "Running" : agentPrompt === null ? "Create agent prompt" : "Show agent prompt"}
            </Button>
          </div>
        </>
      )}
      {promptOpen && (
        <AgentPromptDialog
          prompt={agentPrompt}
          onChange={setAgentPrompt}
          onRegenerate={createAgentPrompt}
          onClose={() => setPromptOpen(false)}
        />
      )}
    </section>
  );
}
