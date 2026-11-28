import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cancelGeneration } from "@/api";
import { parseModuleNames } from "@/lib/moduleNames";
import type { Generation } from "@/lib/useGeneration";

const formatTokens = (tokens: number) => (tokens < 1000 ? `${Math.round(tokens)}` : `${Math.round(tokens / 1000)}k`);

// Makes everything outside root inert, except the window controls, and returns the elements it locked.
// Nothing inside an inert element can be re-enabled, so it locks the siblings at each level from root up to body.
function lockOutside(root: Element): HTMLElement[] {
  const locked: HTMLElement[] = [];
  const controls = document.querySelector("[data-window-controls]");
  const lock = (el: Element) => {
    if (!(el instanceof HTMLElement) || el === controls) return;
    if (controls && el.contains(controls)) {
      for (const child of Array.from(el.children)) lock(child);
      return;
    }
    el.inert = true;
    el.setAttribute("data-locked", "");
    locked.push(el);
  };
  let current: Element = root;
  let parent = root.parentElement;
  while (parent && current !== document.body) {
    for (const sibling of Array.from(parent.children)) if (sibling !== current) lock(sibling);
    current = parent;
    parent = parent.parentElement;
  }
  return locked;
}

export default function GenerationProgress({
  generation,
  lastDuration,
  kind,
}: {
  generation: Generation;
  lastDuration?: number; // seconds of the previous run
  kind?: "modules" | "findings"; // what the streamed text holds: module JSON or markdown findings
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // ponytail: elements React mounts after the lock starts stay unlocked; today only passive streamed text appears during a run
  useEffect(() => {
    const root = rootRef.current;
    // a modal dialog already locks the window
    if (!root || root.closest('[role="dialog"]')) return;
    const previousFocus = document.activeElement;
    const locked = lockOutside(root);
    document.documentElement.classList.add("cursor-progress");
    cancelRef.current?.focus(); // the Run button that had focus is now inert
    return () => {
      for (const el of locked) {
        el.inert = false;
        el.removeAttribute("data-locked");
      }
      document.documentElement.classList.remove("cursor-progress");
      if (previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);
  const { stage, seconds, streamed, stats } = generation;
  const names = kind === "modules" ? parseModuleNames(streamed) : [];
  // ponytail: counts numbered lines at column 0; a nested numbered list at column 0 would over-count
  const findings = kind === "findings" ? (streamed.match(/^\d+\.\s/gm)?.length ?? 0) : 0;
  return (
    <div ref={rootRef} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="spinner" />
        <span role="status" className="text-sm text-muted-foreground tabular-nums">
          {stage}… {seconds}s
          {lastDuration !== undefined && ` · last run ${lastDuration}s`}
        </span>
        <Button ref={cancelRef} variant="outline" size="sm" onClick={cancelGeneration}>
          Cancel
        </Button>
      </div>
      {stats && (
        <p className="text-xs text-muted-foreground tabular-nums">
          Sent {stats.files} {stats.files === 1 ? "file" : "files"}, about {formatTokens(stats.tokens)} tokens
        </p>
      )}
      {streamed !== "" && (
        <p className="text-xs text-muted-foreground tabular-nums">~{formatTokens(streamed.length / 4)} tokens received</p>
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
    </div>
  );
}
