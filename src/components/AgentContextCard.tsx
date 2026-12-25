import { Bot } from "lucide-react";
import { AGENT_GROUPS, estimateTokens, startTokens } from "@/lib/agentContext";
import { CHANGED_CHIP } from "@/lib/changes";
import { filesLabel } from "@/lib/project";
import { formatTokens } from "@/lib/tokens";
import type { AgentFile } from "@/types";

const MAX_SOURCES = 3;

// The grid columns by the number of groups, so no cell stays empty.
const COLUMNS: Record<number, string> = {
  2: "@xl:grid-cols-2",
  3: "@2xl:grid-cols-3",
  4: "@xl:grid-cols-2 @4xl:grid-cols-4",
};

function countPerSource(files: AgentFile[]) {
  const counts = new Map<string, number>();
  for (const { source } of files) counts.set(source, (counts.get(source) ?? 0) + 1);
  return [...counts];
}

function GroupCard({
  group: { id, label, Icon },
  files,
  changedPaths,
  onOpen,
}: {
  group: (typeof AGENT_GROUPS)[number];
  files: AgentFile[];
  changedPaths: ReadonlySet<string>;
  onOpen: (path: string) => void;
}) {
  const sources = countPerSource(files);
  const hidden = sources.slice(MAX_SOURCES).map(([source]) => source);
  const local = files.filter((f) => f.local).length;
  const changed = files.filter((f) => changedPaths.has(f.path)).length;
  return (
    <button
      data-focus-id={`context-group:${id}`}
      className="flex min-w-0 flex-col rounded-lg border bg-card p-3 text-left outline-none transition-colors hover:border-foreground/30 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={() => onOpen(files[0].path)}
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        {label}
      </div>
      <div className="mt-1 w-full text-xs text-muted-foreground">
        {sources.slice(0, MAX_SOURCES).map(([source, count]) => (
          <div key={source} className="flex gap-2">
            <span className="min-w-0 flex-1 truncate" title={source}>
              {source}
            </span>
            {count > 1 && <span className="shrink-0 tabular-nums">{count}</span>}
          </div>
        ))}
        {hidden.length > 0 && <div title={hidden.join("\n")}>+{hidden.length} more</div>}
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-3 text-xs text-muted-foreground">
        <span>
          {filesLabel(files.length)}
          {id !== "config" && ` · ~${formatTokens(estimateTokens(files))} tokens`}
        </span>
        {changed > 0 && <span className={`shrink-0 ${CHANGED_CHIP}`}>{changed} changed</span>}
        {local > 0 && (
          <span className={`shrink-0 ${CHANGED_CHIP}`} title="Ignored by git, not shared with the team">
            {local === files.length ? "local" : `${local} local`}
          </span>
        )}
      </div>
    </button>
  );
}

// `files` is in display order: the first file of a group is the one that opens.
export default function AgentContextCard({
  files,
  changedPaths,
  onOpen,
}: {
  files: AgentFile[];
  changedPaths: ReadonlySet<string>;
  onOpen: (path: string) => void;
}) {
  if (files.length === 0) return null;
  const groups = AGENT_GROUPS.map((group) => ({ group, files: files.filter((f) => f.group === group.id) })).filter(
    (g) => g.files.length > 0,
  );
  return (
    <section className="@container mt-2 rounded-2xl border border-violet-700/20 bg-violet-500/15 p-2 dark:border-violet-300/20">
      <div className="flex flex-wrap items-center gap-x-2 px-1.5 pt-1 pb-2 text-foreground/70">
        <Bot className="size-4 shrink-0" />
        <h2 className="font-medium text-foreground">Agent context</h2>
        <span
          className="text-xs"
          title="Estimated: file size / 4. Sum of all files that load at session start. One agent can load only a part of them."
        >
          {filesLabel(files.length)} · ~{formatTokens(startTokens(files))} tokens at start
        </span>
      </div>
      <div className={`grid grid-cols-1 gap-2 ${COLUMNS[groups.length] ?? ""}`}>
        {groups.map((g) => (
          <GroupCard key={g.group.id} group={g.group} files={g.files} changedPaths={changedPaths} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}
