import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import ChangeStatusLetter from "@/components/ChangeStatusLetter";
import CodeView from "@/components/CodeView";
import DiffView from "@/components/DiffView";
import FileReader from "@/components/FileReader";
import { AGENT_GROUPS, canHoldSecrets, estimateTokens, isBinary, startTokens } from "@/lib/agentContext";
import { CoveredContext, isStale, type FsChanges } from "@/lib/fsChanges";
import { filesLabel, splitPath } from "@/lib/project";
import { formatTokens } from "@/lib/tokens";
import type { AgentFile, ChangedFile } from "@/types";

// Every skill file has the same name, so its folder names it.
function rowLabel(path: string) {
  const parts = splitPath(path);
  return parts.name === "SKILL.md" && parts.dir !== "" ? splitPath(parts.dir) : parts;
}

function FileRow({
  file,
  selected,
  change,
  onSelect,
}: {
  file: AgentFile;
  selected: boolean;
  change: ChangedFile | undefined;
  onSelect: (path: string) => void;
}) {
  const { name, dir } = rowLabel(file.path);
  const tokens = file.group === "config" || isBinary(file) ? "" : `~${formatTokens(estimateTokens([file]))} tokens`;
  const secondary = selected ? "text-foreground/70" : "text-muted-foreground";
  const badge = `shrink-0 rounded border px-1 text-[10px] leading-4 ${secondary}`;
  return (
    <li>
      <button
        className={`w-full rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 ${selected ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
        title={file.path}
        data-focus-id={`context-file:${file.path}`}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(file.path)}
      >
        <div className="flex items-center gap-2">
          <span className="truncate">{name}</span>
          {file.atStart && <span className={badge}>at start</span>}
          {file.local && (
            <span className={badge} title="Ignored by git, not shared with the team">
              local
            </span>
          )}
          {change && <ChangeStatusLetter status={change.status} className="ml-auto shrink-0" />}
        </div>
        <div className={`truncate text-xs ${secondary}`}>{[dir, tokens].filter((part) => part !== "").join(" · ")}</div>
      </button>
    </li>
  );
}

// Starts at the group of the selected file; a later selection does not scroll it.
function AgentFileList({
  files,
  changes,
  selected,
  onSelect,
}: {
  files: AgentFile[];
  changes: Map<string, ChangedFile>;
  selected: AgentFile | undefined;
  onSelect: (path: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const selectedGroup = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (list.current && selectedGroup.current) list.current.scrollTop = selectedGroup.current.offsetTop;
  }, []);
  return (
    <div ref={list} className="relative min-h-0 flex-1 overflow-y-auto">
      {AGENT_GROUPS.map(({ id, label }) => {
        const members = files.filter((f) => f.group === id);
        if (members.length === 0) return null;
        return (
          <section key={id} ref={id === selected?.group ? selectedGroup : undefined} className="p-1">
            <h3 className="flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <span className="tabular-nums">{members.length}</span>
            </h3>
            <ul className="flex flex-col gap-0.5">
              {members.map((f) => (
                <FileRow key={f.path} file={f} selected={f === selected} change={changes.get(f.path)} onSelect={onSelect} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

interface ContentProps {
  repoRoot: string;
  commit: string | null;
  path: string;
  diff: ChangedFile | undefined; // set in the Diff mode
  fs: FsChanges;
}

function Content({ repoRoot, commit, path, diff, fs }: ContentProps) {
  return diff ? (
    <DiffView repoRoot={repoRoot} file={diff} />
  ) : (
    <CodeView repoPath={repoRoot} path={path} commit={commit} visible fs={fs} wrap />
  );
}

// The state of the file at the click on "Show content".
interface Reveal {
  revision: number;
  commit: string | null;
  change: ChangedFile | undefined;
}

const sameChange = (a: ChangedFile | undefined, b: ChangedFile | undefined) =>
  a?.status === b?.status && a?.added === b?.added && a?.deleted === b?.deleted;

// Covers a file that can hold secrets until the click, and again when the file can differ from the one the user
// uncovered or when the screen hides. The caller sets the path as key, so a file switch covers it too.
function SecretContent({ change, ...content }: ContentProps & { change: ChangedFile | undefined }) {
  const { path, commit, diff, fs } = content;
  const hidden = useContext(CoveredContext);
  const region = useRef<HTMLDivElement>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const valid =
    reveal !== null &&
    !hidden &&
    reveal.commit === commit &&
    sameChange(reveal.change, change) &&
    !isStale(fs, reveal.revision, path);
  // During the render, not in an effect: new content must not show for one frame, and an old state that comes back
  // must not uncover it.
  if (reveal !== null && !valid) setReveal(null);
  return (
    <div
      ref={region}
      role="region"
      aria-label={`Content of ${path}`}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
    >
      {valid ? (
        // The change of the click: DiffView loads again for each new object, and a git refresh makes one.
        <Content {...content} diff={diff && reveal.change} />
      ) : (
        <div className="flex flex-col items-start gap-3 p-4">
          <p className="text-sm text-muted-foreground">This file can hold secrets.</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              region.current?.focus(); // this button unmounts
              setReveal({ revision: fs.revision, commit, change });
            }}
          >
            Show content
          </Button>
        </div>
      )}
    </div>
  );
}

export default function AgentContextView({
  repoRoot,
  commit,
  files,
  changes,
  selected,
  onSelect,
  fs,
}: {
  repoRoot: string;
  commit: string | null;
  files: AgentFile[]; // in display order
  changes: Map<string, ChangedFile>; // by path; empty without git or changes
  selected: string;
  onSelect: (path: string) => void;
  fs: FsChanges;
}) {
  const file = files.find((f) => f.path === selected);
  const change = changes.get(selected);
  const secret = file !== undefined && canHoldSecrets(file, files);
  return (
    <div className="@container flex min-h-0 flex-1 flex-col gap-4">
      <div>
        <h2
          tabIndex={-1}
          data-focus-id="context:title"
          className="w-fit rounded-sm text-xl leading-snug font-semibold tracking-tight outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          Agent context
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Files that direct AI coding agents in this repo · {filesLabel(files.length)} · ~{formatTokens(startTokens(files))} tokens
          at start
        </p>
      </div>
      <div className="relative min-h-96 flex-1">
        <div className="absolute inset-0 flex flex-col">
          <FileReader
            repoRoot={repoRoot}
            path={file?.path}
            change={change}
            fileCount={files.length}
            emptyText="This repo has no agent files."
            onSelect={onSelect}
            diffScreen={!secret}
            list={(select) => <AgentFileList files={files} changes={changes} selected={file} onSelect={select} />}
          >
            {(diff) => {
              const content = { repoRoot, commit, path: selected, diff, fs };
              return secret ? <SecretContent key={selected} {...content} change={change} /> : <Content {...content} />;
            }}
          </FileReader>
        </div>
      </div>
    </div>
  );
}
