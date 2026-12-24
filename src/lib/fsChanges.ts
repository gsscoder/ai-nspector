import { createContext, useContext, useEffect, useRef, useState } from "react";
import { contains } from "@/lib/changes";
import type { RepoChanged } from "@/types";

// The change log of one repo, fed by `repo-changed` events. A view remembers the revision of its last load.
export interface FsChanges {
  revision: number;
  // The revision of the newest event that made every path stale.
  allAt: number;
  // The revision of the newest event per repo-relative path.
  touched: Record<string, number>;
}

export const EMPTY_FS: FsChanges = { revision: 0, allAt: 0, touched: {} };

export function recordChange(fs: FsChanges, event: RepoChanged): FsChanges {
  const revision = fs.revision + 1;
  const touched = { ...fs.touched };
  for (const path of event.paths) touched[path] = revision;
  return { revision, allAt: event.all ? revision : fs.allAt, touched };
}

// True while Settings, the diff screen or another repo hides the repo views.
export const CoveredContext = createContext(false);

// scope: the repo-relative file or folder a view shows; "" is the repo root. A change below the scope counts, and
// so does a change of a folder that holds it: a renamed or deleted folder reports only itself.
export function isStale(fs: FsChanges, loaded: number, scope: string): boolean {
  if (fs.allAt > loaded) return true;
  return Object.entries(fs.touched).some(
    ([path, revision]) => revision > loaded && (contains(scope, path) || contains(path, scope)),
  );
}

// Returns a counter that grows each time the view is visible and stale; use it as a reload key.
// A hidden view keeps its stale mark until it shows. The view loads once on mount, so it starts current.
export function useFsReload(fs: FsChanges, scope: string, visible: boolean): number {
  const covered = useContext(CoveredContext);
  const loaded = useRef(fs.revision);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!visible || covered || !isStale(fs, loaded.current, scope)) return;
    loaded.current = fs.revision;
    setReload((count) => count + 1);
  }, [fs, scope, visible, covered]);
  return reload;
}
