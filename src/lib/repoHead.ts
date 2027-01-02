import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { repoHead } from "@/api";
import type { RepoHead } from "@/types";

const SHORT_COMMIT_LENGTH = 7;
const MINUTE_MS = 60_000;
const PATH_SEPARATOR = "\u0000"; // no path contains it

// A detached HEAD has no branch: the short commit names it.
export const branchName = (head: RepoHead): string =>
  head.branch ?? head.commit?.slice(0, SHORT_COMMIT_LENGTH) ?? "HEAD";

// committedAt: Unix seconds; now: milliseconds.
export function formatAge(committedAt: number, now: number): string {
  const minutes = Math.floor((now - committedAt * 1000) / MINUTE_MS);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 30) return `${Math.floor(days / 7)}w`;
  // 12 months of 30 days are less than a year: days 360 to 364 stay at 11 months
  if (days < 365) return `${Math.min(11, Math.floor(days / 30))}mo`;
  return `${Math.floor(days / 365)}y`;
}

function sameHead(a: RepoHead | null | undefined, b: RepoHead | null): boolean {
  if (!a || !b) return a === b;
  return a.branch === b.branch && a.commit === b.commit && a.committedAt === b.committedAt;
}

// The heads of the given repos. null: not a git repo; a missing entry: not loaded yet, or every load failed.
// A path that leaves the list keeps its last head, so a repo that closes again shows it at once.
// known: heads that the caller read itself; they replace the older ones here.
export function useRepoHeads(
  paths: string[],
  known: ReadonlyArray<readonly [string, RepoHead | null]>,
): ReadonlyMap<string, RepoHead | null> {
  const [heads, setHeads] = useState<ReadonlyMap<string, RepoHead | null>>(() => new Map());
  // the caller can pass a new array with the same paths on each render
  const key = paths.join(PATH_SEPARATOR);
  useEffect(() => {
    if (key === "") return;
    let stopped = false;
    let lastRequest = 0;
    // The request of the shown answer per path; an older answer is dropped.
    const shown = new Map<string, number>();
    const load = async (path: string, request: number) => {
      try {
        const head = await repoHead(path);
        if (stopped || request < (shown.get(path) ?? 0)) return;
        shown.set(path, request);
        setHeads((old) => (sameHead(old.get(path), head) ? old : new Map(old).set(path, head)));
      } catch (e) {
        console.error(e);
      }
    };
    const loadAll = () => {
      lastRequest += 1;
      for (const path of key.split(PATH_SEPARATOR)) void load(path, lastRequest);
    };
    loadAll();
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused && !stopped) loadAll();
    });
    return () => {
      stopped = true;
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [key]);
  useEffect(() => {
    setHeads((old) => {
      const changed = known.filter(([path, head]) => !sameHead(old.get(path), head));
      return changed.length === 0 ? old : new Map([...old, ...changed]);
    });
  }, [known]);
  return heads;
}

// The current time in milliseconds, updated each minute.
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
