import { useEffect, useEffectEvent, useState } from "react";
import { openableProjects } from "@/lib/project";
import { TRANSIENT_FOCUS } from "@/lib/session";
import type { RepoPlace, Workspace } from "@/lib/workspaces";

export type Place = RepoPlace | { kind: "start" } | { kind: "settings" };

// The screens the user visited, oldest first; index is the entry on screen, -1 before the first one.
export interface History {
  entries: Place[];
  index: number;
}

type Direction = "back" | "forward";

const EMPTY: History = { entries: [], index: -1 };

// Another file on the diff or agent context screen is the same screen.
export function sameScreen(a: Place, b: Place): boolean {
  if (a.kind !== "repo" || b.kind !== "repo") return a.kind === b.kind;
  return (
    a.root === b.root &&
    a.projectId === b.projectId &&
    a.moduleId === b.moduleId &&
    (a.contextPath === null) === (b.contextPath === null) &&
    (a.diffPath === null) === (b.diffPath === null)
  );
}

const samePlace = (a: Place, b: Place) =>
  sameScreen(a, b) &&
  (a.kind !== "repo" || b.kind !== "repo" || (a.contextPath === b.contextPath && a.diffPath === b.diffPath));

// Modules and git changes that are not loaded yet do not make a place invalid.
export function placeExists(place: Place, workspaces: Workspace[]): boolean {
  if (place.kind !== "repo") return true;
  const { root, projectId, moduleId, contextPath, diffPath } = place;
  const workspace = workspaces.find((w) => w.repo.root === root);
  if (workspace === undefined) return false;
  const { repo, git } = workspace;
  if (contextPath !== null && repo.agentContext.length === 0) return false;
  if (diffPath !== null && git?.changes && !git.changes.files.some((f) => f.path === diffPath)) return false;
  if (projectId === null) return true;
  if (!openableProjects(repo.projects).some((p) => p.id === projectId)) return false;
  const modules = workspace.modules[projectId];
  return moduleId === null || modules === undefined || (modules?.modules.some((m) => m.id === moduleId) ?? false);
}

// An entry that is gone is replaced, not kept: the app left it by itself, and a step back to it would only return here.
export function record(history: History, place: Place, exists: (place: Place) => boolean): History {
  const { entries, index } = history;
  const current = entries[index];
  if (current === undefined) return { entries: [place], index: 0 };
  if (samePlace(current, place)) return history;
  if (sameScreen(current, place) || !exists(current)) {
    return { entries: entries.map((entry, i) => (i === index ? place : entry)), index };
  }
  return { entries: [...entries.slice(0, index + 1), place], index: index + 1 };
}

// The index of the nearest entry that exists and shows another screen.
export function findStep(
  { entries, index }: History,
  direction: Direction,
  exists: (place: Place) => boolean,
): number | undefined {
  const current = entries[index];
  if (current === undefined) return undefined;
  const step = direction === "back" ? -1 : 1;
  for (let i = index + step; i >= 0 && i < entries.length; i += step) {
    if (exists(entries[i]) && !sameScreen(entries[i], current)) return i;
  }
  return undefined;
}

function keyDirection(e: KeyboardEvent): Direction | undefined {
  if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return undefined;
  if (e.key === "ArrowLeft") return "back";
  return e.key === "ArrowRight" ? "forward" : undefined;
}

function mouseDirection(e: MouseEvent): Direction | undefined {
  if (e.button === 3) return "back";
  return e.button === 4 ? "forward" : undefined;
}

// Records each screen change, whatever caused it. back and forward are undefined without a target.
// Also handles Alt+Left, Alt+Right and the back and forward mouse buttons.
export function useNavigation({
  place,
  workspaces,
  enabled,
  goTo,
}: {
  place: Place;
  workspaces: Workspace[];
  enabled: boolean; // false until the session is restored
  goTo: (place: Place) => void;
}): { back: (() => void) | undefined; forward: (() => void) | undefined } {
  const [history, setHistory] = useState(EMPTY);

  useEffect(() => {
    if (enabled) setHistory((current) => record(current, place, (p) => placeExists(p, workspaces)));
  }, [enabled, place, workspaces]);

  function stepIn(direction: Direction) {
    const index = findStep(history, direction, (p) => placeExists(p, workspaces));
    if (index === undefined) return undefined;
    return () => {
      setHistory({ ...history, index });
      goTo(history.entries[index]);
    };
  }
  const back = stepIn("back");
  const forward = stepIn("forward");

  const onShortcut = useEffectEvent((e: Event, direction: Direction | undefined) => {
    // a resize handle uses the arrow keys itself; an open dialog or menu belongs to the current screen
    if (direction === undefined || e.defaultPrevented || document.querySelector(TRANSIENT_FOCUS) !== null) return;
    e.preventDefault();
    (direction === "back" ? back : forward)?.();
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => onShortcut(e, keyDirection(e));
    const onMouseUp = (e: MouseEvent) => onShortcut(e, mouseDirection(e));
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  return { back, forward };
}
