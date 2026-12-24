import { useState, type RefObject } from "react";
import { Ban, Check, ChevronDown, ChevronRight, CircleAlert, Clock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import Markdown from "@/components/Markdown";
import { FADE_IN } from "@/lib/marks";
import { parseModuleNames } from "@/lib/moduleNames";
import { cancelOperation, removeOperation, setTaskExpanded, type Task } from "@/lib/operations";
import { WARNING_CHIP } from "@/lib/project";

const LLM_CONNECTION_ERROR = /LLM server|Network error|HTTP client|credential store/;

const formatTokens = (tokens: number) => (tokens < 1000 ? `${Math.round(tokens)}` : `${Math.round(tokens / 1000)}k`);

function StatusIcon({ state }: { state: Task["state"] }) {
  switch (state.kind) {
    case "waiting":
      return <Clock className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-label="Waiting" />;
    case "queued":
      return <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Queued" />;
    case "running":
      return <span className="spinner mt-0.5" role="status" aria-label="Running" />;
    case "done":
      return <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Done" />;
    case "failed":
      return <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Failed" />;
    case "cancelled":
      return <Ban className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Cancelled" />;
  }
}

function statusParts(task: Task, now: number): (string | undefined)[] {
  const { state } = task;
  switch (state.kind) {
    case "waiting":
      return [task.repoName, "Waiting"];
    case "queued":
      return [task.repoName, "Queued"];
    case "running":
      return [task.repoName, `${task.stage}…`, `${Math.max(0, Math.floor((now - task.startedAt) / 1000))}s`];
    case "done":
      return [task.repoName, `${state.durationSecs}s`, state.summary];
    case "failed":
      return [task.repoName, "Failed"];
    case "cancelled":
      return [task.repoName, "Cancelled", state.summary];
  }
}

function TaskDetails({ task }: { task: Task }) {
  const { state, stats, streamed, analysis } = task;
  const names = task.kind === "modules" ? parseModuleNames(streamed) : [];
  // ponytail: counts numbered lines at column 0; a nested numbered list at column 0 would over-count
  const findings = task.kind === "findings" ? (streamed.match(/^\d+\.\s/gm)?.length ?? 0) : 0;
  return (
    <div className="flex flex-col gap-1 border-t px-3 py-2">
      {task.lastDurationSecs !== undefined && (
        <p className="text-xs text-muted-foreground tabular-nums">Last run {task.lastDurationSecs}s</p>
      )}
      {stats && (
        <p className="text-xs text-muted-foreground tabular-nums">
          Sent {stats.files} {stats.files === 1 ? "file" : "files"}, about {formatTokens(stats.tokens)} tokens
        </p>
      )}
      {streamed !== "" && (
        <p className="text-xs text-muted-foreground tabular-nums">~{formatTokens(streamed.length / 4)} tokens received</p>
      )}
      {analysis && (
        <p className="text-xs break-words text-muted-foreground">
          Module {analysis.index} of {analysis.total}: {analysis.moduleName}
        </p>
      )}
      {names.length > 0 && (
        <p className="text-xs break-words text-muted-foreground">
          Found {names.length} {names.length === 1 ? "module" : "modules"}: {names.join(", ")}…
        </p>
      )}
      {findings > 0 && (
        <p className="text-xs text-muted-foreground">
          ~{findings} {findings === 1 ? "finding" : "findings"} so far in this module
        </p>
      )}
      {task.kind === "findings" && streamed !== "" && (
        <Markdown text={streamed} className="max-h-32 overflow-y-auto text-xs text-muted-foreground" />
      )}
      {state.kind === "failed" && (
        <p role="alert" className="text-xs break-words text-destructive">
          {state.error}
          {LLM_CONNECTION_ERROR.test(state.error) && " (LLM settings are under Settings.)"}
        </p>
      )}
    </div>
  );
}

export default function TaskCard({
  task,
  now,
  onOpen,
  paneShown,
}: {
  task: Task;
  now: number;
  onOpen: (task: Task) => void;
  paneShown: RefObject<boolean>;
}) {
  const [added] = useState(() => paneShown.current);
  const running = task.state.kind === "running";
  const waiting = task.state.kind === "waiting";
  const pending = waiting || task.state.kind === "queued";
  const detailsOpen = task.expanded ?? running;
  const action = running || pending ? "Cancel" : "Remove";
  return (
    <li
      className={`rounded-xl border bg-card ${waiting ? "border-amber-700/70 dark:border-amber-300/50" : ""} ${added ? FADE_IN : ""}`}
    >
      <div className="flex items-start gap-1 p-1.5">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-2 rounded-md p-1.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => onOpen(task)}
        >
          <StatusIcon state={task.state} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium" title={task.title}>
              {task.title}
            </span>
            <span className="block truncate text-xs text-muted-foreground tabular-nums">
              {statusParts(task, now)
                .filter((part) => part)
                .join(" · ")}
            </span>
            {waiting && <span className={`mt-1 block w-fit max-w-full ${WARNING_CHIP}`}>OVERVIEW REQUIRED</span>}
          </span>
        </button>
        {!pending && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Details"
            aria-expanded={detailsOpen}
            onClick={() => setTaskExpanded(task.id, !detailsOpen)}
          >
            {detailsOpen ? <ChevronDown /> : <ChevronRight />}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-destructive hover:text-destructive"
          aria-label={action}
          title={action}
          onClick={() => (running ? cancelOperation(task.id) : removeOperation(task.id))}
        >
          <X />
        </Button>
      </div>
      {detailsOpen && <TaskDetails task={task} />}
    </li>
  );
}
