import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Info, LoaderCircle, RotateCw, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import LlmHint from "@/components/LlmHint";
import { cancelOperation, generateOverview, suggestOverviewFiles } from "@/api";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { newOperationId, runOperation, useOperationRunning } from "@/lib/operations";
import { splitPath } from "@/lib/project";
import type { DocFile, OverviewInfo, Repo } from "@/types";

// Mirrors MAX_PROMPT_TOKENS in src-tauri/src/modules.rs; the backend enforces it too.
const MAX_PROMPT_TOKENS = 100_000;

// Mirrors MAX_FILES in src-tauri/src/overview.rs; the backend enforces it too.
const MAX_FILES = 5;

const tokensOf = (bytes: number) => Math.round(bytes / 4);

// The candidates, best first, that fit the file limit and the token budget together.
const pickPaths = (candidates: DocFile[]) => {
  const paths = new Set<string>();
  let bytes = 0;
  for (const doc of candidates) {
    if (paths.size >= MAX_FILES) break;
    if (tokensOf(bytes + doc.size) > MAX_PROMPT_TOKENS) continue;
    paths.add(doc.path);
    bytes += doc.size;
  }
  return paths;
};

// The AI picks first, in model order; the other docs keep the scan order.
const picksFirst = (docs: DocFile[], picks: string[]) => {
  const rank = (d: DocFile) => (picks.includes(d.path) ? picks.indexOf(d.path) : picks.length);
  return [...docs].sort((a, b) => rank(a) - rank(b));
};

export default function OverviewDialog({
  repo,
  overview,
  onGenerated,
  onClose,
}: {
  repo: Repo;
  overview: OverviewInfo | null;
  onGenerated: (info: OverviewInfo) => void;
  onClose: () => void;
}) {
  // The parent mounts this dialog on every open, so the selection always starts from the last run's files that still
  // exist. When none remain, it stays empty until the suggestion arrives.
  const [selected, setSelected] = useState(
    () => new Set(repo.docs.filter((d) => overview?.files.includes(d.path)).map((d) => d.path)),
  );
  const [suggesting, setSuggesting] = useState(() => repo.docs.length > 0 && selected.size === 0);
  const [picks, setPicks] = useState<string[]>([]);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  // The answer is reused until a cancel or a failure; also one call under StrictMode.
  const request = useRef<{ opId: number; answer: Promise<string[] | null>; pending: boolean }>(null);
  const mounted = useRef(false);
  // A choice of the user wins over an answer that arrives later.
  const touched = useRef(false);
  const llmBlocked = useLlmBlocked();
  const running = useOperationRunning(`overview:${repo.root}`);

  const listed = picksFirst(repo.docs, picks);
  const files = listed.filter((d) => selected.has(d.path));
  const tokens = tokensOf(files.reduce((sum, d) => sum + d.size, 0));
  const overBudget = tokens > MAX_PROMPT_TOKENS;
  const atLimit = files.length >= MAX_FILES;

  const suggestedByRules = () => pickPaths(repo.docs.filter((d) => d.suggested));

  // The name rules apply to a null answer, a failed call and picks that match no doc.
  async function selectSuggested() {
    touched.current = false;
    if (!request.current) {
      const opId = newOperationId();
      request.current = { opId, answer: suggestOverviewFiles(repo.root, opId), pending: true };
    }
    const current = request.current;
    setSuggesting(true);
    setSuggestError(null);
    setCancelled(false);
    let answer: string[] = [];
    let error: string | null = null;
    try {
      answer = (await current.answer) ?? [];
    } catch (e) {
      error = String(e);
    }
    current.pending = false;
    // A cancelled call must not change the dialog.
    if (request.current !== current) return;
    if (error !== null) request.current = null;
    setSuggestError(error);
    setSuggesting(false);
    if (touched.current) return;
    const picked = picksFirst(repo.docs, answer).filter((d) => answer.includes(d.path));
    setPicks(answer);
    setSelected(picked.length > 0 ? pickPaths(picked) : suggestedByRules());
  }

  function cancelSuggestion() {
    if (request.current) void cancelOperation(request.current.opId);
    request.current = null;
    setSuggesting(false);
    setCancelled(true);
    if (!touched.current && selected.size === 0) setSelected(suggestedByRules());
  }

  const suggestOnOpen = useEffectEvent(() => {
    if (suggesting) void selectSuggested();
  });
  useEffect(() => {
    mounted.current = true;
    suggestOnOpen();
    return () => {
      mounted.current = false;
      // StrictMode mounts again at once, and that mount reuses the request.
      queueMicrotask(() => {
        if (!mounted.current && request.current?.pending) void cancelOperation(request.current.opId);
      });
    };
  }, []);

  function toggle(path: string) {
    touched.current = true;
    const next = new Set(selected);
    if (!next.delete(path)) next.add(path);
    setSelected(next);
  }

  // The dialog closes at start; the parent binds onGenerated to the repo, so the result lands even after unmount.
  async function generate(infer: boolean) {
    onClose();
    const result = await runOperation(
      {
        title: `Generating overview files for ${repo.name}`,
        repoRoot: repo.root,
        repoName: repo.name,
        key: `overview:${repo.root}`,
        lastDurationSecs: overview?.durationSecs,
      },
      (opId) => generateOverview(repo.root, infer ? [] : files.map((d) => d.path), infer, opId),
    );
    if (result) onGenerated(result);
  }

  const noDocs = repo.docs.length === 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <div>
          <DialogTitle>Repository overview</DialogTitle>
          <DialogDescription>
            {noDocs
              ? "No documentation found. The app can infer the overview from the repo structure: file paths and manifest files. No source code is sent. The result can be less accurate."
              : "Select the documentation files that describe this repo. The LLM writes the overview from them."}
          </DialogDescription>
          {overview && (
            <p className="mt-1 text-xs text-muted-foreground">Generated {new Date(overview.generatedAt).toLocaleDateString()}</p>
          )}
          {overview && overview.files.length > 0 && (
            <p className="mt-1 break-words text-xs text-muted-foreground">Files: {overview.files.join(", ")}</p>
          )}
        </div>
        {noDocs ? (
          <div className="flex items-center gap-2 self-end">
            <LlmHint />
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={llmBlocked || running} onClick={() => generate(true)}>
              <Sparkles />
              {overview ? "Regenerate" : "Generate"}
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" disabled={running || suggesting} onClick={() => void selectSuggested()}>
                Select suggested
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={running}
                onClick={() => {
                  touched.current = true;
                  setSelected(new Set());
                }}
              >
                None
              </Button>
            </div>
            {suggesting && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
                <p role="status">The Helper model suggests files…</p>
                <Button variant="ghost" size="icon-xs" aria-label="Cancel suggestion" title="Cancel suggestion" onClick={cancelSuggestion}>
                  <X />
                </Button>
              </div>
            )}
            {(cancelled || suggestError) && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {suggestError ? (
                  <p role="alert" className="min-w-0 break-words text-destructive">
                    The Helper model could not suggest files: {suggestError}
                  </p>
                ) : (
                  <p role="status">Suggestion cancelled</p>
                )}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Restart suggestion"
                  title="Restart suggestion"
                  disabled={running}
                  onClick={() => void selectSuggested()}
                >
                  <RotateCw />
                </Button>
              </div>
            )}
            <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto rounded-lg border p-1">
              {listed.map((d) => {
                const { name, dir } = splitPath(d.path);
                return (
                  <li key={d.path}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/60">
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={selected.has(d.path)}
                        disabled={running || (atLimit && !selected.has(d.path))}
                        onChange={() => toggle(d.path)}
                      />
                      <span className="min-w-0 flex-1 truncate font-mono text-xs" title={d.path}>
                        <span className="text-muted-foreground">{dir === "" ? "" : `${dir}/`}</span>
                        {name}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">{Math.ceil(d.size / 1024)} KB</span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Info className="size-3.5 shrink-0" />
              The text of the selected files is sent to the LLM.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground tabular-nums">
                {files.length}/{MAX_FILES} files · ~{tokens} tokens
                {atLimit && ` · ${MAX_FILES} files maximum`}
                {overBudget && <span className="text-destructive"> · Too many tokens. Select fewer files.</span>}
              </p>
              <div className="flex items-center gap-2">
                <LlmHint />
                <Button disabled={files.length === 0 || overBudget || llmBlocked || running} onClick={() => generate(false)}>
                  <Sparkles />
                  {overview ? "Regenerate" : "Generate"}
                </Button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
