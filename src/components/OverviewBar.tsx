import { useEffect, useId, useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, RefreshCw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import Markdown from "@/components/Markdown";
import { readFile } from "@/api";
import type { OverviewInfo } from "@/types";

// Mirrors BRIEF_FILE in src-tauri/src/overview.rs.
const BRIEF_PATH = ".ainspector/brief.md";

// Mirrors OVERVIEW_FILE in src-tauri/src/overview.rs.
const OVERVIEW_PATH = ".ainspector/overview.md";

// Mirrors INFERRED_SOURCE_LINE in src-tauri/src/overview.rs: the first line of an inferred overview.
const INFERRED_SOURCE_LINE = "Source: inferred from repo structure; no documentation found";

type OverviewText =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; brief: string; inferred: boolean; body: string };

// The overview body without the source line; the line shows apart as a caption.
const splitSourceLine = (full: string) => {
  const inferred = full.split(/\r?\n/, 1)[0] === INFERRED_SOURCE_LINE;
  return { inferred, body: inferred ? full.slice(INFERRED_SOURCE_LINE.length).trimStart() : full };
};

export default function OverviewBar({
  repoRoot,
  overview,
  expanded,
  onExpandedChange,
  onOpenDialog,
}: {
  repoRoot: string;
  overview: OverviewInfo | null | undefined;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onOpenDialog: () => void;
}) {
  const [tab, setTab] = useState<"full" | "brief">("full");
  const [text, setText] = useState<OverviewText>({ kind: "loading" });
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const contentId = useId();

  useEffect(() => {
    setCopyError(null);
    if (!expanded || !overview) return;
    setText({ kind: "loading" });
    let stale = false;
    Promise.all([readFile(repoRoot, BRIEF_PATH), readFile(repoRoot, OVERVIEW_PATH)])
      .then(([brief, full]) => !stale && setText({ kind: "loaded", brief, ...splitSourceLine(full) }))
      .catch((e) => !stale && setText({ kind: "error", message: String(e) }));
    return () => {
      stale = true;
    };
  }, [repoRoot, overview, expanded]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!overview) {
    return (
      <div className="shrink-0 rounded-xl border bg-card p-1.5">
        <Button variant="ghost" size="sm" className="w-full justify-start" onClick={onOpenDialog}>
          <Sparkles />
          Create overview
        </Button>
      </div>
    );
  }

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
    <section className="shrink-0 rounded-xl border bg-card p-1.5">
      <div className="flex items-center gap-1">
        <p className="mr-auto min-w-0 truncate px-2.5 text-[0.8rem] font-medium">
          Overview
          <span className="ml-2 font-normal text-muted-foreground">
            Generated {new Date(overview.generatedAt).toLocaleDateString()}
          </span>
        </p>
        {expanded && (
          <div className="flex items-center gap-1">
            <div role="group" aria-label="Overview text" className="flex gap-0.5">
              <Button
                variant={tab === "full" ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={tab === "full"}
                onClick={() => {
                  setTab("full");
                  setCopyError(null);
                }}
              >
                Full
              </Button>
              <Button
                variant={tab === "brief" ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={tab === "brief"}
                onClick={() => {
                  setTab("brief");
                  setCopyError(null);
                }}
              >
                Brief
              </Button>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label="Regenerate" title="Regenerate" onClick={onOpenDialog}>
              <RefreshCw />
            </Button>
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
        <Button
          variant="ghost"
          size="icon-sm"
          className="rounded-full"
          aria-expanded={expanded}
          aria-controls={contentId}
          aria-label={expanded ? "Collapse overview" : "Expand overview"}
          title={expanded ? "Collapse overview" : "Expand overview"}
          onClick={() => onExpandedChange(!expanded)}
        >
          {expanded ? <ChevronUp /> : <ChevronDown />}
        </Button>
      </div>
      {expanded && (
        <div id={contentId} className="mt-1 max-h-[50vh] overflow-y-auto px-2.5 pb-2">
          {text.kind === "loading" && <p className="text-sm text-muted-foreground">Loading…</p>}
          {text.kind === "error" && (
            <p role="alert" className="text-sm text-destructive">
              {text.message}
            </p>
          )}
          {text.kind === "loaded" &&
            (tab === "full" ? (
              <>
                {text.inferred && <p className="text-xs text-muted-foreground">{INFERRED_SOURCE_LINE}</p>}
                <Markdown text={text.body} />
              </>
            ) : (
              <Markdown text={text.brief} />
            ))}
          {copyError && (
            <p role="alert" className="text-sm text-destructive">
              {copyError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
