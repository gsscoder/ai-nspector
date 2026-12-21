import { useEffect, useMemo, useState } from "react";
import { fileDiff, readFile } from "@/api";
import BidiNotice from "@/components/BidiNotice";
import { ADDED_TEXT, DELETED_TEXT } from "@/lib/changes";
import { addedHunks, limitLines, MAX_DIFF_LINES, parseDiff, splitRows, type DiffLine, type Hunk } from "@/lib/diff";
import { useDiffContext } from "@/lib/diffContext";
import { cn } from "@/lib/utils";
import type { ChangedFile } from "@/types";

// path: the file the text belongs to, so the text of a previous file never shows under a new one.
interface Loaded {
  path: string;
  text: string;
  hunks: Hunk[];
}

const ROW_BACKGROUND = { context: "", added: "bg-green-500/10", removed: "bg-red-500/10" };
const HIGHLIGHT_BACKGROUND = {
  context: "",
  added: "bg-green-500/35 dark:bg-green-500/25",
  removed: "bg-red-500/25",
};
const SIGN = {
  context: { char: "", className: "" },
  added: { char: "+", className: ADDED_TEXT },
  removed: { char: "−", className: DELETED_TEXT },
};
const FILLER =
  "bg-muted/50 bg-[repeating-linear-gradient(-45deg,var(--border)_0_1px,transparent_1px_6px)]";

function Gutter({ line, num, className }: { line: DiffLine; num: number | null; className?: string }) {
  return (
    <span
      className={cn(
        "w-12 shrink-0 border-r pr-2 text-right tabular-nums select-none",
        line.kind === "context" ? "text-muted-foreground" : "text-foreground/70",
        className,
      )}
    >
      {num}
    </span>
  );
}

function Content({ line }: { line: DiffLine }) {
  const { highlight } = line;
  const points = highlight ? Array.from(line.text) : [];
  return (
    <span className="min-w-0 flex-1 pr-4 break-words whitespace-pre-wrap">
      {highlight ? (
        <>
          {points.slice(0, highlight.start).join("")}
          <span className={cn("rounded-xs box-decoration-clone", HIGHLIGHT_BACKGROUND[line.kind])}>
            {points.slice(highlight.start, highlight.end).join("")}
          </span>
          {points.slice(highlight.end).join("")}
        </>
      ) : (
        line.text
      )}
    </span>
  );
}

function Sign({ kind }: { kind: DiffLine["kind"] }) {
  return <span className={cn("w-5 shrink-0 text-center select-none", SIGN[kind].className)}>{SIGN[kind].char}</span>;
}

function UnifiedLine({ line }: { line: DiffLine }) {
  return (
    <div className={cn("flex", ROW_BACKGROUND[line.kind])}>
      <Gutter line={line} num={line.oldNum} />
      <Gutter line={line} num={line.newNum} />
      <Sign kind={line.kind} />
      <Content line={line} />
    </div>
  );
}

function SplitCell({ line, num, left }: { line: DiffLine | null; num: "oldNum" | "newNum"; left: boolean }) {
  if (line === null) return <div aria-hidden className={cn("min-w-0", FILLER, left && "border-r")} />;
  return (
    <div className={cn("flex min-w-0", ROW_BACKGROUND[line.kind], left && "border-r")}>
      <Gutter line={line} num={line[num]} className="w-10 @3xl:w-12" />
      <Sign kind={line.kind} />
      <Content line={line} />
    </div>
  );
}

function HunkView({ hunk, split }: { hunk: Hunk; split: boolean }) {
  const rows = useMemo(() => (split ? splitRows(hunk.lines) : []), [hunk, split]);
  return (
    <section className="not-first:border-t">
      <div className="sticky top-0 z-10 truncate border-b bg-muted px-4 py-1 text-xs text-foreground/80">
        {hunk.header}
      </div>
      {split
        ? rows.map((row, i) => (
            <div key={i} className="grid grid-cols-2">
              <SplitCell line={row.left} num="oldNum" left />
              <SplitCell line={row.right} num="newNum" left={false} />
            </div>
          ))
        : hunk.lines.map((line, i) => <UnifiedLine key={i} line={line} />)}
    </section>
  );
}

// Loads the diff of a changed file and shows it. The effect depends on the file object: each git refresh passes a
// new one, so the text reloads. The old text stays until the new one arrives, unless the path changed.
export default function DiffView({ repoRoot, file }: { repoRoot: string; file: ChangedFile }) {
  const { split } = useDiffContext();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // A failed load never drops the loaded text of the same path, so the scroll stays.
  const [failure, setFailure] = useState<{ path: string; error: string } | null>(null);

  useEffect(() => {
    let stale = false;
    const untracked = file.status === "untracked";
    void (async () => {
      try {
        const text = await (untracked ? readFile(repoRoot, file.path) : fileDiff(repoRoot, file.path));
        if (stale) return;
        setFailure(null);
        setLoaded({ path: file.path, text, hunks: untracked ? addedHunks(text) : parseDiff(text) });
      } catch (e) {
        if (stale) return;
        setFailure({ path: file.path, error: String(e) });
      }
    })();
    return () => {
      stale = true;
    };
  }, [repoRoot, file]);

  const shown = useMemo(() => limitLines(loaded?.hunks ?? [], MAX_DIFF_LINES), [loaded]);

  const error = failure?.path === file.path ? failure.error : null;
  const alert = error !== null && (
    <p role="alert" className="shrink-0 p-4 text-sm text-destructive">
      {error}
    </p>
  );
  if (!loaded || loaded.path !== file.path)
    return alert || <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
  return (
    <>
      {alert}
      <BidiNotice text={loaded.text} />
      {shown.total === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          No text changes to show. The file is binary or empty, or only its mode changed.
        </p>
      ) : (
        <div
          role="region"
          aria-label={`Changes in ${file.path}`}
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto font-mono text-[13px] leading-relaxed focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
        >
          {shown.hunks.map((hunk, i) => (
            <HunkView key={i} hunk={hunk} split={split} />
          ))}
          {shown.shown < shown.total && (
            <p className="border-t p-4 font-sans text-sm text-muted-foreground">
              First {shown.shown} of {shown.total} lines.
              {file.status !== "deleted" && " Open the file in the editor to see the rest."}
            </p>
          )}
        </div>
      )}
    </>
  );
}
