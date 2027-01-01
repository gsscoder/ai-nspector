// Pure diff model: parses the output of `git diff` for one file into hunks, highlights the changed part of
// paired lines and builds the rows of the split view.
export type DiffLineKind = "context" | "added" | "removed";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldNum: number | null;
  newNum: number | null;
  /** Half-open range of the changed part, in code points of `text`. */
  highlight: { start: number; end: number } | null;
}

export interface Hunk {
  header: string;
  lines: DiffLine[];
}

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/** A diff of one file can have tens of thousands of lines; the views show at most this many. */
export const MAX_DIFF_LINES = 5000;

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

const withoutCarriageReturn = (text: string): string => (text.endsWith("\r") ? text.slice(0, -1) : text);

function highlightOf(start: number, end: number): DiffLine["highlight"] {
  return start < end ? { start, end } : null;
}

// The changed range of an old and new line: what remains after the common prefix and suffix. Both ranges are
// null when nothing is shared, as the range would cover the whole line.
function changedRanges(oldText: string, newText: string): [DiffLine["highlight"], DiffLine["highlight"]] {
  const oldPoints = Array.from(oldText);
  const newPoints = Array.from(newText);
  let prefix = 0;
  while (prefix < oldPoints.length && prefix < newPoints.length && oldPoints[prefix] === newPoints[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < oldPoints.length - prefix &&
    suffix < newPoints.length - prefix &&
    oldPoints[oldPoints.length - 1 - suffix] === newPoints[newPoints.length - 1 - suffix]
  ) {
    suffix++;
  }
  if (prefix === 0 && suffix === 0) return [null, null];
  return [highlightOf(prefix, oldPoints.length - suffix), highlightOf(prefix, newPoints.length - suffix)];
}

// A run of removed lines directly followed by a run of added lines forms a group; its lines pair by position.
function highlightPairs(lines: DiffLine[]): DiffLine[] {
  const result = [...lines];
  let i = 0;
  while (i < result.length) {
    if (result[i].kind !== "removed") {
      i++;
      continue;
    }
    const removedStart = i;
    while (i < result.length && result[i].kind === "removed") i++;
    const addedStart = i;
    while (i < result.length && result[i].kind === "added") i++;
    const pairs = Math.min(addedStart - removedStart, i - addedStart);
    for (let k = 0; k < pairs; k++) {
      const [oldRange, newRange] = changedRanges(result[removedStart + k].text, result[addedStart + k].text);
      result[removedStart + k] = { ...result[removedStart + k], highlight: oldRange };
      result[addedStart + k] = { ...result[addedStart + k], highlight: newRange };
    }
  }
  return result;
}

const KIND_OF_MARKER: Record<string, DiffLineKind | undefined> = { " ": "context", "+": "added", "-": "removed" };

export function parseDiff(text: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: { header: string; lines: DiffLine[] } | null = null;
  let oldNum = 0;
  let newNum = 0;
  for (const raw of text.split("\n")) {
    const row = withoutCarriageReturn(raw);
    // A type change has two sections, and the headers of the second are not lines of the first hunk.
    if (row.startsWith("diff --git ")) {
      current = null;
      continue;
    }
    const header = HUNK_HEADER.exec(row);
    if (header) {
      oldNum = Number(header[1]);
      newNum = Number(header[2]);
      current = { header: row, lines: [] };
      hunks.push(current);
      continue;
    }
    const kind = KIND_OF_MARKER[row.charAt(0)];
    if (!current || !kind) continue;
    current.lines.push({
      kind,
      text: row.slice(1),
      oldNum: kind === "added" ? null : oldNum,
      newNum: kind === "removed" ? null : newNum,
      highlight: null,
    });
    if (kind !== "added") oldNum++;
    if (kind !== "removed") newNum++;
  }
  return hunks.map((hunk) => ({ header: hunk.header, lines: highlightPairs(hunk.lines) }));
}

/** The diff of an untracked file: one hunk with every line added. */
export function addedHunks(text: string): Hunk[] {
  if (text === "") return [];
  const rows = text.split("\n").map(withoutCarriageReturn);
  if (text.endsWith("\n")) rows.pop();
  const lines = rows.map((row, i): DiffLine => ({ kind: "added", text: row, oldNum: null, newNum: i + 1, highlight: null }));
  return [{ header: `@@ -0,0 +1,${lines.length} @@`, lines }];
}

export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const current = lines[i];
    if (current.kind === "context") {
      rows.push({ left: current, right: current });
      i++;
    } else if (current.kind === "added") {
      rows.push({ left: null, right: current });
      i++;
    } else {
      const removedStart = i;
      while (i < lines.length && lines[i].kind === "removed") i++;
      const addedStart = i;
      while (i < lines.length && lines[i].kind === "added") i++;
      const removed = lines.slice(removedStart, addedStart);
      const added = lines.slice(addedStart, i);
      for (let k = 0; k < Math.max(removed.length, added.length); k++) {
        rows.push({ left: removed[k] ?? null, right: added[k] ?? null });
      }
    }
  }
  return rows;
}

/** Cuts the hunks after `max` lines in total; `total` counts all lines, `shown` the kept ones. */
export function limitLines(hunks: Hunk[], max: number): { hunks: Hunk[]; total: number; shown: number } {
  const total = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  if (total <= max) return { hunks, total, shown: total };
  const kept: Hunk[] = [];
  let left = max;
  for (const hunk of hunks) {
    if (left <= 0) break;
    kept.push(hunk.lines.length <= left ? hunk : { header: hunk.header, lines: hunk.lines.slice(0, left) });
    left -= hunk.lines.length;
  }
  return { hunks: kept, total, shown: max };
}

export function diffCounts(hunks: Hunk[]): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const hunk of hunks) {
    for (const { kind } of hunk.lines) {
      if (kind === "added") added++;
      else if (kind === "removed") deleted++;
    }
  }
  return { added, deleted };
}
