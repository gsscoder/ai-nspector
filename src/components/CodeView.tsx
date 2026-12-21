import { useEffect, useRef, useState } from "react";
import { readFile } from "@/api";
import BidiNotice from "@/components/BidiNotice";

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

// text: the loaded text, for the bidirectional control character check.
type State = { html: string; text: string } | { error: string } | null;

// Full-width row; a Shiki line span is inline and would only cover its text.
const LINE_HIGHLIGHT = ["inline-block", "w-full", "bg-amber-500/15"];

// line: 1-based source line.
export interface LineJump {
  line: number;
}

// jump: the line to scroll to and highlight; a new object scrolls again.
// commit: the HEAD commit of the repo; a new one reloads the text.
export default function CodeView({
  repoPath,
  path,
  jump,
  commit,
}: {
  repoPath: string;
  path: string;
  jump?: LineJump;
  commit: string | null;
}) {
  const [state, setState] = useState<State>(null);
  const codeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stale = false;
    setState(null);
    void (async () => {
      try {
        const text = await readFile(repoPath, path);
        const { codeToHtml } = await import("shiki"); // lazy: big bundle
        const lang = LANGS[path.split(".").pop() ?? ""] ?? "text";
        const dark = document.documentElement.classList.contains("dark");
        const html = await codeToHtml(text, { lang, theme: dark ? "github-dark" : "github-light" });
        if (!stale) setState({ html, text });
      } catch (e) {
        if (!stale) setState({ error: String(e) });
      }
    })();
    return () => {
      stale = true;
    };
  }, [repoPath, path, commit]);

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
      <BidiNotice text={state.text} />
      <div
        ref={codeRef}
        className="min-h-0 flex-1 overflow-auto text-[13px] leading-relaxed [&_pre]:w-max [&_pre]:min-w-full [&_pre]:bg-transparent! [&_pre]:p-4 [&_pre]:outline-none"
        dangerouslySetInnerHTML={{ __html: state.html }} // Shiki output: source text is escaped
      />
    </>
  );
}
