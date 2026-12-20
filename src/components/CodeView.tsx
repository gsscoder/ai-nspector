import { useEffect, useRef, useState } from "react";
import { fileDiff, readFile } from "@/api";
import Notice from "@/components/Notice";

const LANGS: Record<string, string> = {
  py: "python",
  pyi: "python",
  cs: "csharp",
  razor: "razor",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  vue: "vue",
  svelte: "svelte",
  rs: "rust",
  go: "go",
};

// bidi: the text holds a bidirectional control character (Trojan Source).
type State = { html: string; bidi: boolean } | { error: string } | null;

const BIDI_CONTROL = /[‪-‮⁦-⁩]/;

// Full-width row; a Shiki line span is inline and would only cover its text.
const LINE_HIGHLIGHT = ["inline-block", "w-full", "bg-amber-500/15"];

// line: 1-based source line.
export interface LineJump {
  line: number;
}

// jump: the line to scroll to and highlight; a new object scrolls again. content "diff": the change of the file against HEAD.
// commit: the HEAD commit of the repo; a new one reloads the text.
export default function CodeView({
  repoPath,
  path,
  jump,
  content = "file",
  commit,
}: {
  repoPath: string;
  path: string;
  jump?: LineJump;
  content?: "file" | "diff";
  commit: string | null;
}) {
  const [state, setState] = useState<State>(null);
  const [bidiDismissed, setBidiDismissed] = useState(false);
  const codeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stale = false;
    setState(null);
    setBidiDismissed(false);
    void (async () => {
      try {
        const text = await (content === "diff" ? fileDiff(repoPath, path) : readFile(repoPath, path));
        const { codeToHtml } = await import("shiki"); // lazy: big bundle
        const lang = content === "diff" ? "diff" : (LANGS[path.split(".").pop() ?? ""] ?? "text");
        const dark = document.documentElement.classList.contains("dark");
        const html = await codeToHtml(text, { lang, theme: dark ? "github-dark" : "github-light" });
        if (!stale) setState({ html, bidi: BIDI_CONTROL.test(text) });
      } catch (e) {
        if (!stale) setState({ error: String(e) });
      }
    })();
    return () => {
      stale = true;
    };
  }, [repoPath, path, content, commit]);

  useEffect(() => {
    if (!jump || !state || !("html" in state)) return;
    // Shiki emits one .line span per source line
    const row = codeRef.current?.querySelectorAll(".line")[jump.line - 1];
    if (!(row instanceof HTMLElement)) return;
    row.classList.add(...LINE_HIGHLIGHT);
    row.scrollIntoView({ block: "center" });
    return () => row.classList.remove(...LINE_HIGHLIGHT);
  }, [state, jump]);

  if (!state) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
  if ("error" in state) return <p className="p-4 text-sm text-destructive">{state.error}</p>;
  return (
    <>
      {state.bidi && !bidiDismissed && (
        <Notice tone="warning" onDismiss={() => setBidiDismissed(true)}>
          This file contains bidirectional control characters. The code can look different from what it does.
        </Notice>
      )}
      <div
        ref={codeRef}
        className="min-h-0 flex-1 overflow-auto text-[13px] leading-relaxed [&_pre]:w-max [&_pre]:min-w-full [&_pre]:bg-transparent! [&_pre]:p-4 [&_pre]:outline-none"
        dangerouslySetInnerHTML={{ __html: state.html }} // Shiki output: source text is escaped
      />
    </>
  );
}
