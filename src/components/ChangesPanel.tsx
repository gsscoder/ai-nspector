import { useState, type ReactNode, type RefObject } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import BranchMenu from "@/components/BranchMenu";
import { ADDED_TEXT, CHANGE_STATUS, DELETED_TEXT } from "@/lib/changes";
import { FADE_IN, usePaneShown } from "@/lib/marks";
import { splitPath } from "@/lib/project";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/lib/workspaces";
import type { BranchKind, ChangedFile } from "@/types";

function ChangeRow({
  file,
  open,
  onOpen,
  paneShown,
}: {
  file: ChangedFile;
  open: boolean;
  onOpen: () => void;
  paneShown: RefObject<boolean>;
}) {
  const [added] = useState(() => paneShown.current);
  const { name, dir } = splitPath(file.path);
  const status = CHANGE_STATUS[file.status];
  return (
    <li className={added ? FADE_IN : undefined}>
      <button
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
          open ? "bg-foreground/10" : "hover:bg-foreground/5",
        )}
        title={file.path}
        aria-current={open ? "true" : undefined}
        data-focus-id={`change:${file.path}`}
        onClick={onOpen}
      >
        <span className="min-w-0 flex-1 truncate">
          {name}
          {dir && (
            <span className={cn("pl-1.5 text-xs", open ? "text-foreground/70" : "text-muted-foreground")}>{dir}</span>
          )}
        </span>
        {file.added !== undefined && file.deleted !== undefined && (
          <span className="shrink-0 font-mono text-xs tabular-nums">
            <span className={ADDED_TEXT}>+{file.added}</span> <span className={DELETED_TEXT}>−{file.deleted}</span>
          </span>
        )}
        <span
          role="img"
          aria-label={status.label}
          title={status.label}
          className={`w-3 shrink-0 text-center font-mono text-xs font-semibold ${status.className}`}
        >
          {status.letter}
        </span>
      </button>
    </li>
  );
}

export default function ChangesPanel({
  workspace,
  openPath,
  switching,
  onOpen,
  onRefresh,
  onSwitch,
}: {
  workspace: Workspace | undefined;
  openPath: string | null;
  switching: boolean;
  onOpen: (path: string) => void;
  onRefresh: () => void;
  onSwitch: (kind: BranchKind, name: string) => void;
}) {
  const git = workspace?.git;
  const changes = git?.changes ?? null;
  const paneShown = usePaneShown();

  let body: ReactNode;
  if (!workspace) body = <p className="px-2 text-sm text-muted-foreground">No repo open</p>;
  else if (git === undefined) body = <p className="px-2 text-sm text-muted-foreground">Loading…</p>;
  else if (git === null) body = <p className="px-2 text-sm text-muted-foreground">Not a git repo</p>;
  else if (changes === null)
    body = (
      <p className="px-2 text-sm text-pretty text-muted-foreground">
        This repo defines its own git filter, so the changes are not read.
      </p>
    );
  else if (changes.files.length === 0) body = <p className="px-2 text-sm text-muted-foreground">No changes</p>;
  else {
    const files = changes.files;
    const addedTotal = files.reduce((sum, f) => sum + (f.added ?? 0), 0);
    const deletedTotal = files.reduce((sum, f) => sum + (f.deleted ?? 0), 0);
    const counted = files.some((f) => f.added !== undefined);
    body = (
      <>
        <div className="flex items-center gap-2 px-2 pb-1 text-xs text-muted-foreground">
          {changes.total > files.length && (
            <span className="min-w-0 truncate">
              First {files.length} of {changes.total} files
            </span>
          )}
          {counted && (
            <span className="ml-auto shrink-0 font-mono tabular-nums">
              <span className={ADDED_TEXT}>+{addedTotal}</span> <span className={DELETED_TEXT}>−{deletedTotal}</span>
            </span>
          )}
        </div>
        <ul className="flex flex-col gap-0.5">
          {files.map((file) => (
            <ChangeRow
              key={file.path}
              file={file}
              open={file.path === openPath}
              onOpen={() => onOpen(file.path)}
              paneShown={paneShown}
            />
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      {workspace && git && (
        <div className="flex h-9 shrink-0 items-center px-2">
          <BranchMenu
            repoRoot={workspace.repo.root}
            git={git}
            switching={switching}
            triggerClassName="flex min-w-0 max-w-full items-center rounded-md px-1 text-sm outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:bg-muted"
            onSwitch={onSwitch}
          />
        </div>
      )}
      <div className="flex h-10 shrink-0 items-center pr-2 pl-4">
        <h2 className="flex-1 text-xs font-medium text-muted-foreground">Changes</h2>
        {changes && <span className="text-xs text-muted-foreground tabular-nums">{changes.total}</span>}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-1 text-muted-foreground"
          aria-label="Refresh changes"
          title="Refresh changes"
          data-focus-id="changes:refresh"
          disabled={!workspace}
          onClick={onRefresh}
        >
          <RefreshCw />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2">{body}</div>
    </>
  );
}
