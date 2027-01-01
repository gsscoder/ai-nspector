import { useEffect, useRef, useState } from "react";
import { readFile } from "@/api";
import BidiNotice from "@/components/BidiNotice";
import { useFsReload, type FsChanges } from "@/lib/fsChanges";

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
  md: "markdown",
  mdc: "markdown",
  json: "json",
  toml: "toml",
};

// Shiki runs on the UI thread: at this size about 0.3 s for JSON and 1 s for TypeScript, so a longer text gets no colors.
const MAX_COLORED_LENGTH = 200_000;

// repoPath, path: the file the result belongs to, so the text of a previous file never shows under a new one.
// text: the loaded text, for the bidirectional control character check.
type State = { repoPath: string; path: string } & ({ html: string; text: string } | { error: string });

const NO_WRAP = "[&_pre]:w-max [&_pre]:min-w-full";
const WRAP = "[&_pre]:max-w-[90ch] [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere";

// Full-width row; a Shiki line span is inline and would only cover its text.
const LINE_HIGHLIGHT = ["inline-block", "w-full", "bg-amber-500/15"];

// line: 1-based source line.
export interface LineJump {
  line: number;
}

// jump: the line to scroll to and highlight; a new object scrolls again, a reload of the text does not.
// commit: the HEAD commit of the repo; a new one reloads the text.
// visible, fs: a change of the file reloads the text while the view is visible, and when it shows again.
// wrap: breaks long lines, for prose; else they scroll.
export default function CodeView({
  repoPath,
  path,
  jump,
  commit,
  visible,
  fs,
  wrap = false,
}: {
  repoPath: string;
  path: string;
  jump?: LineJump;
  commit: string | null;
  visible: boolean;
  fs: FsChanges;
  wrap?: boolean;
}) {
  const [loaded, setLoaded] = useState<State | null>(null);
  const codeRef = useRef<HTMLDivElement>(null);
  const doneJump = useRef<LineJump | null>(null);
  const reload = useFsReload(fs, path, visible);
  // The old text stays during a reload of the same file, so a save does not flash.
  const state = loaded?.repoPath === repoPath && loaded.path === path ? loaded : null;

  useEffect(() => {
    let stale = false;
    void (async () => {
      try {
        const text = await readFile(repoPath, path);
        const { codeToHtml } = await import("shiki"); // lazy: big bundle
        const extension = path.split(".").pop()?.toLowerCase() ?? "";
        const known = Object.prototype.hasOwnProperty.call(LANGS, extension) ? LANGS[extension] : "text";
        const lang = text.length > MAX_COLORED_LENGTH ? "text" : known;
        const dark = document.documentElement.classList.contains("dark");
        const html = await codeToHtml(text, { lang, theme: dark ? "github-dark" : "github-light" });
        if (!stale) setLoaded({ repoPath, path, html, text });
      } catch (e) {
        if (!stale) setLoaded({ repoPath, path, error: String(e) });
      }
    })();
    return () => {
      stale = true;
    };
  }, [repoPath, path, commit, reload]);

  useEffect(() => {
    if (!jump || jump === doneJump.current || !state || !("html" in state)) return;
    doneJump.current = jump;
    // Shiki emits one .line span per source line
    const row = codeRef.current?.querySelectorAll(".line")[jump.line - 1];
    if (!(row instanceof HTMLElement)) return;
    row.classList.add(...LINE_HIGHLIGHT);
    row.scrollIntoView({ block: "center" });
    return () => row.classList.remove(...LINE_HIGHLIGHT);
  }, [state, jump]);

  if (!state) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
  if ("error" in state)
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        {state.error}
      </p>
    );
  if (state.text === "") return <p className="p-4 text-sm text-muted-foreground">This file is empty.</p>;
  return (
    <>
      <BidiNotice text={state.text} />
      <div
        ref={codeRef}
        className={`min-h-0 flex-1 overflow-auto text-[13px] leading-relaxed ${wrap ? WRAP : NO_WRAP} [&_pre]:bg-transparent! [&_pre]:p-4 [&_pre]:outline-none`}
        dangerouslySetInnerHTML={{ __html: state.html }} // Shiki output: source text is escaped
      />
    </>
  );
}
