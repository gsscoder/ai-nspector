// Tests of the pure diff model in diff.ts.
import { describe, expect, it } from "vitest";
import { addedHunks, diffCounts, limitLines, parseDiff, splitRows } from "@/lib/diff";
import type { DiffLine, Hunk } from "@/lib/diff";

const HEAD = "diff --git a/f.ts b/f.ts\nindex 1..2 100644\n--- a/f.ts\n+++ b/f.ts\n";

const line = (kind: DiffLine["kind"], text: string): DiffLine => ({
  kind,
  text,
  oldNum: null,
  newNum: null,
  highlight: null,
});

const hunkOf = (...kinds: DiffLine["kind"][]): Hunk => ({
  header: "@@ -1 +1 @@",
  lines: kinds.map((kind, i) => line(kind, String(i))),
});

describe("parseDiff", () => {
  it("numbers the lines from the hunk header", () => {
    const [hunk] = parseDiff(`${HEAD}@@ -10,3 +20,3 @@ fn\n keep\n-old\n+new\n tail\n`);
    expect(hunk.header).toBe("@@ -10,3 +20,3 @@ fn");
    expect(hunk.lines.map((l) => [l.kind, l.oldNum, l.newNum])).toEqual([
      ["context", 10, 20],
      ["removed", 11, null],
      ["added", null, 21],
      ["context", 12, 22],
    ]);
  });

  it("reads a header without counts", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\n-a\n+b\n");
    expect(hunk.lines.map((l) => [l.oldNum, l.newNum])).toEqual([[1, null], [null, 1]]);
  });

  it("keeps several hunks apart", () => {
    const hunks = parseDiff("@@ -1,1 +1,1 @@\n-a\n+b\n@@ -9,1 +9,2 @@\n x\n+y\n");
    expect(hunks).toHaveLength(2);
    expect(hunks[1].lines.map((l) => [l.newNum, l.text])).toEqual([[9, "x"], [10, "y"]]);
  });

  it("skips text before the first hunk, including lines that look like changes", () => {
    const hunks = parseDiff(`${HEAD}@@ -1 +1 @@\n-a\n+b\n`);
    expect(hunks).toHaveLength(1);
    expect(hunks[0].lines).toHaveLength(2);
  });

  it("ignores the no newline marker", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n");
    expect(hunk.lines.map((l) => l.text)).toEqual(["a", "b"]);
  });

  it("strips one trailing carriage return per line", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\r\n-a\r\r\n+b\r\n");
    expect(hunk.header).toBe("@@ -1 +1 @@");
    expect(hunk.lines.map((l) => l.text)).toEqual(["a\r", "b"]);
  });

  // a file that becomes a symlink has two sections: the second headers must not count as code
  it("reads the two sections of a type change without header lines", () => {
    const removal = "diff --git a/f b/f\ndeleted file mode 100644\nindex 1..0\n--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n";
    const addition = "diff --git a/f b/f\nnew file mode 120000\nindex 0..2\n--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+target\n";
    const hunks = parseDiff(removal + addition);
    expect(hunks.map((h) => h.lines.filter((l) => l.text !== "").map((l) => [l.kind, l.text]))).toEqual([
      [["removed", "old"]],
      [["added", "target"]],
    ]);
    expect(diffCounts(hunks)).toEqual({ added: 1, deleted: 1 });
  });

  it("gives no hunk for binary, header-only and empty input", () => {
    expect(parseDiff("diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n")).toEqual([]);
    expect(parseDiff(HEAD)).toEqual([]);
    expect(parseDiff("")).toEqual([]);
  });

  it("handles added-only and removed-only hunks without highlight", () => {
    const [added] = parseDiff("@@ -0,0 +1,2 @@\n+a\n+b\n");
    expect(added.lines.map((l) => [l.kind, l.newNum, l.highlight])).toEqual([["added", 1, null], ["added", 2, null]]);
    const [removed] = parseDiff("@@ -1,2 +0,0 @@\n-a\n-b\n");
    expect(removed.lines.map((l) => [l.kind, l.oldNum, l.highlight])).toEqual([["removed", 1, null], ["removed", 2, null]]);
  });
});

describe("highlight", () => {
  it("marks the middle between the common prefix and suffix on both sides", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\n-const a = 1;\n+const a = 22;\n");
    expect(hunk.lines[0].highlight).toEqual({ start: 10, end: 11 });
    expect(hunk.lines[1].highlight).toEqual({ start: 10, end: 12 });
  });

  it("pairs by position and leaves the extra lines plain", () => {
    const [hunk] = parseDiff("@@ -1,2 +1,3 @@\n-aX\n-bX\n+aY\n+bY\n+cY\n");
    expect(hunk.lines.map((l) => l.highlight)).toEqual([
      { start: 1, end: 2 },
      { start: 1, end: 2 },
      { start: 1, end: 2 },
      { start: 1, end: 2 },
      null,
    ]);
  });

  it("does not pair a removed run with a later separate added run", () => {
    const [hunk] = parseDiff("@@ -1,3 +1,3 @@\n-aX\n b\n+aY\n");
    expect(hunk.lines.map((l) => l.highlight)).toEqual([null, null, null]);
  });

  it("gives no highlight without a common prefix and suffix", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\n-abc\n+xyz\n");
    expect(hunk.lines.map((l) => l.highlight)).toEqual([null, null]);
  });

  it("gives no highlight to a side with an empty changed range", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\n-ab\n+abc\n");
    expect(hunk.lines[0].highlight).toBeNull();
    expect(hunk.lines[1].highlight).toEqual({ start: 2, end: 3 });
  });

  it("counts code points, so emoji stay whole", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\n-a😀b\n+a🎉b\n");
    expect(hunk.lines[0].highlight).toEqual({ start: 1, end: 2 });
    expect(hunk.lines[1].highlight).toEqual({ start: 1, end: 2 });
  });
});

describe("addedHunks", () => {
  it("makes one hunk with every line added", () => {
    const hunks = addedHunks("a\nb\n");
    expect(hunks).toHaveLength(1);
    expect(hunks[0].header).toBe("@@ -0,0 +1,2 @@");
    expect(hunks[0].lines.map((l) => [l.kind, l.text, l.oldNum, l.newNum, l.highlight])).toEqual([
      ["added", "a", null, 1, null],
      ["added", "b", null, 2, null],
    ]);
  });

  it("adds no empty line for the final line break, but keeps inner empty lines", () => {
    expect(addedHunks("a").flatMap((h) => h.lines)).toHaveLength(1);
    expect(addedHunks("a\n\n").flatMap((h) => h.lines.map((l) => l.text))).toEqual(["a", ""]);
  });

  it("strips carriage returns and gives no hunk for empty text", () => {
    expect(addedHunks("a\r\nb\r\n")[0].lines.map((l) => l.text)).toEqual(["a", "b"]);
    expect(addedHunks("")).toEqual([]);
  });
});

describe("limitLines", () => {
  const hunks = [hunkOf("added", "added", "added"), hunkOf("context", "removed")];

  it("keeps everything under the limit", () => {
    expect(limitLines(hunks, 10)).toEqual({ hunks, total: 5, shown: 5 });
  });

  it("cuts inside a hunk and drops the hunks after it", () => {
    const result = limitLines(hunks, 2);
    expect(result.total).toBe(5);
    expect(result.shown).toBe(2);
    expect(result.hunks).toHaveLength(1);
    expect(result.hunks[0].lines).toHaveLength(2);
  });

  it("cuts across hunks", () => {
    const result = limitLines(hunks, 4);
    expect(result.shown).toBe(4);
    expect(result.hunks.map((h) => h.lines.length)).toEqual([3, 1]);
  });
});

describe("diffCounts", () => {
  it("counts added and removed lines over all hunks", () => {
    expect(diffCounts([hunkOf("added", "context", "removed"), hunkOf("added", "added")])).toEqual({ added: 3, deleted: 1 });
    expect(diffCounts([])).toEqual({ added: 0, deleted: 0 });
  });
});

describe("splitRows", () => {
  const texts = (rows: ReturnType<typeof splitRows>) =>
    rows.map((r) => [r.left?.text ?? null, r.right?.text ?? null]);

  it("shows context on both sides", () => {
    const ctx = line("context", "c");
    expect(splitRows([ctx])).toEqual([{ left: ctx, right: ctx }]);
  });

  it("pairs a removed run with the added run that follows", () => {
    const rows = splitRows([line("removed", "a"), line("removed", "b"), line("added", "x"), line("added", "y")]);
    expect(texts(rows)).toEqual([["a", "x"], ["b", "y"]]);
  });

  it("fills the right side when more lines are removed", () => {
    const rows = splitRows([line("removed", "a"), line("removed", "b"), line("added", "x")]);
    expect(texts(rows)).toEqual([["a", "x"], ["b", null]]);
  });

  it("fills the left side when more lines are added", () => {
    const rows = splitRows([line("removed", "a"), line("added", "x"), line("added", "y")]);
    expect(texts(rows)).toEqual([["a", "x"], [null, "y"]]);
  });

  it("gives a lone added line a null left and a lone removed line a null right", () => {
    const rows = splitRows([line("context", "c"), line("added", "x"), line("context", "d"), line("removed", "z")]);
    expect(texts(rows)).toEqual([["c", "c"], [null, "x"], ["d", "d"], ["z", null]]);
  });

  it("does not pair an added run with a removed run that follows it", () => {
    const rows = splitRows([line("added", "x"), line("removed", "a")]);
    expect(texts(rows)).toEqual([[null, "x"], ["a", null]]);
  });
});
