import { useEffect, useState } from "react";
import { Check, Copy, Pencil, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import LlmHint from "@/components/LlmHint";
import Markdown from "@/components/Markdown";
import { createAgentPrompt } from "@/api";
import { useConfirmations } from "@/lib/confirmations";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { useOverviewGate } from "@/lib/overviewGate";
import { runOperation, useOperationBusy, useOperationRunning, type TaskMeta } from "@/lib/operations";
import {
  agentPromptKey,
  editPrompt,
  flushPrompt,
  setCreatedPrompt,
  usePromptDraft,
  type ReportRef,
} from "@/lib/reports";
import type { Report } from "@/types";

export default function AgentPromptPanel({
  repoRoot,
  report,
  task,
}: {
  repoRoot: string;
  report: Report;
  task: Omit<TaskMeta, "key" | "reportId">; // the task that writes the prompt
}) {
  const ref: ReportRef = { repoRoot, projectId: report.projectId, reportId: report.id };
  const key = agentPromptKey(ref);
  const draft = usePromptDraft(ref);
  const prompt = draft?.prompt ?? report.agentPrompt;
  const edited = draft !== undefined || report.agentPromptEdited;
  const creating = useOperationRunning(key);
  const llmBlocked = useLlmBlocked();
  const busy = useOperationBusy(key);
  const onCreateOverview = useOverviewGate();
  const { confirmations } = useConfirmations();
  const saved = report.saveError === null; // the prompt is written from and into the report file
  const actionable = report.modules.some((m) => m.status === "done");
  const [editing, setEditing] = useState(false); // raw text in a textarea instead of rendered markdown
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const error = draft?.saveError ?? copyError;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function create() {
    // a save that runs later would replace the new prompt
    if (!(await flushPrompt(ref))) return;
    setEditing(false);
    const text = await runOperation(
      { ...task, key, reportId: report.id },
      (opId) => createAgentPrompt(repoRoot, report.projectId, report.id, opId),
      { onCreateOverview },
    );
    if (text !== null) setCreatedPrompt(ref, text);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt ?? "");
      setCopyError(null);
      setCopied(true);
    } catch (e) {
      setCopyError(`Cannot copy the prompt: ${String(e)}`);
    }
  }

  const createButton = (label: string) => (
    <Button
      variant="outline"
      disabled={busy || !saved || !actionable || llmBlocked}
      onClick={() => (edited && confirmations.regeneratePrompt ? setConfirming(true) : create())}
    >
      {creating ? <span className="spinner" /> : <Sparkles />}
      {creating ? "Running" : label}
    </Button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 border-t p-4">
      <p className="text-sm text-muted-foreground">
        Edit the prompt if needed, then copy it into your coding agent. It lists the changes the findings call for.
      </p>
      {prompt !== null &&
        (editing && !creating ? (
          <textarea
            className="field min-h-40 flex-1 resize-none py-2 font-mono text-xs leading-relaxed"
            aria-label="Agent prompt"
            value={prompt}
            onChange={(e) => editPrompt(ref, e.target.value)}
            onBlur={() => void flushPrompt(ref)}
          />
        ) : (
          <Markdown text={prompt} className="field min-h-40 flex-1 overflow-y-auto py-2" />
        ))}
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!actionable && <span className="text-xs text-muted-foreground">No findings to act on</span>}
        {!saved && <span className="text-xs text-muted-foreground">The report is not saved</span>}
        <LlmHint />
        {prompt === null ? (
          createButton("Create")
        ) : (
          <>
            <Button
              variant={editing ? "secondary" : "outline"}
              aria-pressed={editing}
              disabled={creating}
              onClick={() => setEditing(!editing)}
            >
              <Pencil />
              Edit
            </Button>
            {createButton("Regenerate")}
            <Button disabled={prompt === ""} onClick={copy}>
              {copied ? <Check /> : <Copy />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          title="Regenerate the agent prompt?"
          description="The new prompt replaces your edits."
          action="Regenerate"
          confirmation="regeneratePrompt"
          onConfirm={create}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
