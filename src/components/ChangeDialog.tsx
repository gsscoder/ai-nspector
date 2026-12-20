import { useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import CodeView from "@/components/CodeView";
import { openInEditor } from "@/api";
import type { ChangedFile } from "@/types";

type Mode = "source" | "diff";

const MODES: { value: Mode; label: string }[] = [
  { value: "source", label: "Source" },
  { value: "diff", label: "Diff" },
];

// A deleted file has no source; an untracked file has no diff against HEAD.
const modesOf = ({ status }: ChangedFile) =>
  MODES.filter(({ value }) => (value === "source" ? status !== "deleted" : status !== "untracked"));

export default function ChangeDialog({
  repoRoot,
  commit,
  file,
  onClose,
}: {
  repoRoot: string;
  commit: string | null;
  file: ChangedFile;
  onClose: () => void;
}) {
  const modes = modesOf(file);
  const [mode, setMode] = useState<Mode>(modes.some((m) => m.value === "diff") ? "diff" : "source");
  const [openError, setOpenError] = useState<string | null>(null);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-4xl">
        <div className="flex items-center gap-2">
          <DialogTitle className="min-w-0 flex-1 truncate font-mono text-sm font-normal" title={file.path}>
            {file.path}
          </DialogTitle>
          {modes.length > 1 && (
            <div role="group" aria-label="Content" className="flex gap-0.5 rounded-lg border bg-card p-0.5">
              {modes.map(({ value, label }) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={mode === value ? "secondary" : "ghost"}
                  className={mode === value ? "" : "text-muted-foreground"}
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}
          {file.status !== "deleted" && (
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Open in editor"
              title="Open in editor"
              onClick={() =>
                openInEditor(repoRoot, file.path).then(
                  () => setOpenError(null),
                  (e) => setOpenError(`Cannot open the file: ${String(e)}`),
                )
              }
            >
              <ExternalLink />
            </Button>
          )}
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onClose}>
            <X />
            Close
          </Button>
        </div>
        {openError && (
          <p role="alert" className="text-sm text-destructive">
            {openError}
          </p>
        )}
        <div className="flex h-[60vh] min-h-0 flex-col overflow-hidden rounded-lg border bg-card">
          <CodeView repoPath={repoRoot} path={file.path} content={mode === "diff" ? "diff" : "file"} commit={commit} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
