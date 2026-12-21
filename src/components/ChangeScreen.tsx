import { useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import DiffLayoutToggle from "@/components/DiffLayoutToggle";
import DiffView from "@/components/DiffView";
import { openInEditor } from "@/api";
import { ADDED_TEXT, CHANGE_STATUS, DELETED_TEXT } from "@/lib/changes";
import { splitPath } from "@/lib/project";
import type { Workspace } from "@/lib/workspaces";

export default function ChangeScreen({
  workspace,
  path,
  onClose,
}: {
  workspace: Workspace;
  path: string;
  onClose: () => void;
}) {
  const [openError, setOpenError] = useState<string | null>(null);
  const file = workspace.git?.changes?.files.find((f) => f.path === path);
  const { name, dir } = splitPath(path);

  return (
    <div className="@container flex h-full min-h-0 flex-col overflow-hidden rounded-xl border bg-card">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b py-1.5 pr-1.5 pl-4">
        <span className="min-w-0 grow basis-40 truncate text-sm" title={path}>
          {name}
          {dir && <span className="pl-1.5 text-xs text-muted-foreground">{dir}</span>}
        </span>
        {file && (
          <>
            <span className={`shrink-0 text-xs font-medium ${CHANGE_STATUS[file.status].className}`}>
              {CHANGE_STATUS[file.status].label}
            </span>
            {file.added !== undefined && file.deleted !== undefined && (
              <span className="shrink-0 font-mono text-xs tabular-nums">
                <span className={ADDED_TEXT}>+{file.added}</span> <span className={DELETED_TEXT}>−{file.deleted}</span>
              </span>
            )}
          </>
        )}
        <DiffLayoutToggle />
        {file && file.status !== "deleted" && (
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Open in editor"
            title="Open in editor"
            onClick={() =>
              openInEditor(workspace.repo.root, path).then(
                () => setOpenError(null),
                (e) => setOpenError(`Cannot open the file: ${String(e)}`),
              )
            }
          >
            <ExternalLink />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          aria-label="Close diff"
          title="Close diff"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      {openError && (
        <p role="alert" className="shrink-0 border-b px-4 py-2 text-sm text-destructive">
          {openError}
        </p>
      )}
      {file ? (
        <DiffView repoRoot={workspace.repo.root} file={file} />
      ) : (
        <p className="p-4 text-sm text-muted-foreground">
          {workspace.git === undefined
            ? "Loading…"
            : workspace.git?.changes
              ? "This file has no changes."
              : "The changes are not available."}
        </p>
      )}
    </div>
  );
}
