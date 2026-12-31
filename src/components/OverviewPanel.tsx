import { useEffect, useState } from "react";
import { Check, Copy, RefreshCw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import Markdown from "@/components/Markdown";
import { readFile } from "@/api";
import type { OverviewInfo } from "@/types";

// Mirrors BRIEF_FILE in src-tauri/src/overview.rs.
const BRIEF_PATH = ".code-probe/brief.md";

// Mirrors OVERVIEW_FILE in src-tauri/src/overview.rs.
const OVERVIEW_PATH = ".code-probe/overview.md";

// Mirrors INFERRED_SOURCE_LINE in src-tauri/src/overview.rs: the first line of an inferred overview.
const INFERRED_SOURCE_LINE = "Source: inferred from repo structure; no documentation found";

const TABS: { value: "full" | "brief"; label: string }[] = [
  { value: "full", label: "Full" },
  { value: "brief", label: "Brief" },
];

type OverviewText =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; brief: string; inferred: boolean; body: string };

// A changed overview can lack one of its files: the other one must still show.
const readOrExplain = (repoRoot: string, path: string) => readFile(repoRoot, path).catch((e) => String(e));

// Local time as yyyy-dd-MM: the day comes before the month.
const formatGeneratedDate = (generatedAt: string) => {
  const date = new Date(generatedAt);
  const twoDigits = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${twoDigits(date.getDate())}-${twoDigits(date.getMonth() + 1)}`;
};

// The overview body without the source line; the line shows apart as a caption.
const splitSourceLine = (full: string) => {
  const inferred = full.split(/\r?\n/, 1)[0] === INFERRED_SOURCE_LINE;
  return { inferred, body: inferred ? full.slice(INFERRED_SOURCE_LINE.length).trimStart() : full };
};

// Shown where the user needs an overview that the repo does not have.
export function CreateOverview({ onOpenDialog }: { onOpenDialog: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="secondary" size="sm" className="w-fit justify-start" onClick={onOpenDialog}>
        <Sparkles />
        Create overview
      </Button>
      <p className="text-sm text-pretty text-muted-foreground">AI tasks wait for a repo overview before they run.</p>
    </div>
  );
}

export default function OverviewPanel({
  repoRoot,
  overview,
  changed,
  onOpenDialog,
}: {
  repoRoot: string | undefined;
  overview: OverviewInfo | null | undefined;
  changed: boolean; // files are there, but not as this app wrote them: they show for review
  onOpenDialog: () => void;
}) {
  const [tab, setTab] = useState<"full" | "brief">("full");
  const [text, setText] = useState<OverviewText>({ kind: "loading" });
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    setCopyError(null);
    if (!repoRoot || !(overview || changed)) return;
    setText({ kind: "loading" });
    let stale = false;
    const read = changed ? readOrExplain : readFile;
    Promise.all([read(repoRoot, BRIEF_PATH), read(repoRoot, OVERVIEW_PATH)])
      .then(([brief, full]) => !stale && setText({ kind: "loaded", brief, ...splitSourceLine(full) }))
      .catch((e) => !stale && setText({ kind: "error", message: String(e) }));
    return () => {
      stale = true;
    };
  }, [repoRoot, overview, changed]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (text.kind !== "loaded") return;
    try {
      await navigator.clipboard.writeText(tab === "full" ? text.body : text.brief);
      setCopyError(null);
      setCopied(true);
    } catch (e) {
      setCopyError(`Cannot copy the overview: ${String(e)}`);
    }
  }

  return (
    <>
      <div className="flex h-10 shrink-0 items-center pr-2 pl-4">
        <h2 className="flex-1 text-xs font-medium text-muted-foreground">Overview</h2>
        {(overview || changed) && (
          <div className="flex items-center gap-1">
            <div role="group" aria-label="Overview text" className="flex gap-0.5">
              {TABS.map(({ value, label }) => (
                <Button
                  key={value}
                  variant={tab === value ? "secondary" : "ghost"}
                  size="xs"
                  aria-pressed={tab === value}
                  onClick={() => {
                    setTab(value);
                    setCopyError(null);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            {overview && (
              <Button variant="ghost" size="icon-sm" aria-label="Regenerate" title="Regenerate" onClick={onOpenDialog}>
                <RefreshCw />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={copied ? "Copied" : "Copy"}
              title={copied ? "Copied" : "Copy"}
              disabled={text.kind !== "loaded"}
              onClick={copy}
            >
              {copied ? <Check /> : <Copy />}
            </Button>
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-2">
        {repoRoot === undefined && <p className="text-sm text-muted-foreground">No repo open</p>}
        {repoRoot !== undefined && overview === null && <CreateOverview onOpenDialog={onOpenDialog} />}
        {repoRoot !== undefined && (overview || changed) && (
          <>
            <p
              className={
                overview
                  ? "w-fit rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground tabular-nums"
                  : "text-xs text-pretty text-amber-700 dark:text-amber-300"
              }
            >
              {overview
                ? `Generated ${formatGeneratedDate(overview.generatedAt)}`
                : "Unverified files, shown for review. The app does not send them to the AI."}
            </p>
            {text.kind === "loading" && <p className="mt-3 text-sm text-muted-foreground">Loading…</p>}
            {text.kind === "error" && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {text.message}
              </p>
            )}
            {text.kind === "loaded" &&
              (tab === "full" ? (
                <>
                  {text.inferred && <p className="mt-1 text-xs text-muted-foreground">{INFERRED_SOURCE_LINE}</p>}
                  <Markdown text={text.body} className="mt-3 text-sm" />
                </>
              ) : (
                <Markdown text={text.brief} className="mt-3 text-sm" />
              ))}
            {copyError && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {copyError}
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}
