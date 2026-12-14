import { useEffect, useState } from "react";
import { Check, Copy, Pencil, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import LlmHint from "@/components/LlmHint";
import Markdown from "@/components/Markdown";
import { useLlmBlocked } from "@/lib/llmConfigured";

export default function AgentPromptDialog({
  prompt,
  onChange,
  onRegenerate,
  onClose,
}: {
  prompt: string | null; // null until the first generation succeeds
  onChange: (text: string) => void;
  onRegenerate: () => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false); // raw text in a textarea instead of rendered markdown
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const llmBlocked = useLlmBlocked();

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt ?? "");
      setCopyError(null);
      setCopied(true);
    } catch (e) {
      setCopyError(`Cannot copy the prompt: ${String(e)}`);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <div>
          <DialogTitle>Agent prompt</DialogTitle>
          <DialogDescription>
            Edit the prompt if needed, then copy it into your coding agent. It lists the changes the findings call for.
          </DialogDescription>
        </div>
        {editing ? (
          <textarea
            className="field h-80 resize-none py-2 font-mono text-xs leading-relaxed"
            aria-label="Agent prompt"
            value={prompt ?? ""}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <Markdown text={prompt ?? ""} className="field h-80 overflow-y-auto py-2" />
        )}
        {copyError && (
          <p role="alert" className="text-sm text-destructive">
            {copyError}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <LlmHint />
          <Button
            variant={editing ? "secondary" : "outline"}
            size="icon"
            aria-label="Edit"
            aria-pressed={editing}
            title={editing ? "Show formatted" : "Edit"}
            disabled={prompt === null}
            onClick={() => setEditing(!editing)}
          >
            <Pencil />
          </Button>
          <Button variant="outline" disabled={llmBlocked} onClick={onRegenerate}>
            <Sparkles />
            {prompt === null ? "Generate" : "Regenerate"}
          </Button>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button disabled={prompt === null || prompt === ""} onClick={copy}>
            {copied ? <Check /> : <Copy />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
