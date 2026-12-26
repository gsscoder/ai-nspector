// Tests of DiffView.tsx: load by status, the Unified and Split layouts, reload on a new file object, the cut note.
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import DiffView from "@/components/DiffView";
import { DiffContext } from "@/lib/diffContext";
import { callsOf, deferred, mockCommands } from "@/test/ipc";
import type { ChangedFile } from "@/types";

const DIFF = ["@@ -1,3 +1,3 @@", " keep", "-const a = 1;", "+const a = 2;", " tail", ""].join("\n");
const REPLACED = ["@@ -1,2 +1,2 @@", " keep", "-old", "+new", ""].join("\n");

const view = (file: ChangedFile, split = false) => (
  <DiffContext.Provider value={{ split, setSplit: () => {}, openDiff: () => {} }}>
    <DiffView repoRoot="/repo" file={file} />
  </DiffContext.Provider>
);

const show = (file: ChangedFile, split = false) => render(view(file, split));

// a diff of 5001 lines renders too slowly for the default timeout under coverage
const LONG_DIFF_TIMEOUT_MS = 30_000;

describe("DiffView", () => {
  it("shows a unified diff with both line numbers and the hunk header", async () => {
    mockCommands({ file_diff: () => DIFF });
    show({ path: "a.ts", status: "modified" });
    await screen.findByText("@@ -1,3 +1,3 @@");
    const region = screen.getByRole("region", { name: "Changes in a.ts" });
    expect(region.textContent).toContain("const a = 1;");
    expect(region.textContent).toContain("const a = 2;");
    expect(region.querySelectorAll(".bg-green-500\\/10").length).toBe(1);
    expect(region.querySelectorAll(".bg-red-500\\/10").length).toBe(1);
    expect(region.querySelectorAll(".grid-cols-2").length).toBe(0);
  });

  it("shows the changed part of a paired line", async () => {
    mockCommands({ file_diff: () => DIFF });
    show({ path: "a.ts", status: "modified" });
    await screen.findByText("@@ -1,3 +1,3 @@");
    expect(screen.getAllByText("1").some((el) => el.className.includes("rounded-xs"))).toBe(true);
  });

  it("pairs removed and added lines in Split and fills the missing side", async () => {
    mockCommands({ file_diff: () => ["@@ -1,2 +1,3 @@", "-one", "+uno", "+dos", ""].join("\n") });
    show({ path: "a.ts", status: "modified" }, true);
    await screen.findByText("@@ -1,2 +1,3 @@");
    const rows = screen.getByRole("region").querySelectorAll(".grid-cols-2");
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector("[aria-hidden]")).toBeNull();
    const filler = rows[1].querySelector("[aria-hidden]");
    expect(filler).not.toBeNull();
    expect(rows[1].firstElementChild).toBe(filler);
  });

  it("reads an untracked file and shows every line as added", async () => {
    const calls = mockCommands({ read_file: () => "x\ny\n" });
    show({ path: "n.ts", status: "untracked" });
    await screen.findByText("@@ -0,0 +1,2 @@");
    const region = screen.getByRole("region");
    expect(region.querySelectorAll(".bg-green-500\\/10").length).toBe(2);
    expect(callsOf(calls, "file_diff").length).toBe(0);
  });

  it("shows only removed lines for a deleted file", async () => {
    mockCommands({ file_diff: () => ["@@ -1,2 +0,0 @@", "-gone", "-too", ""].join("\n") });
    show({ path: "d.ts", status: "deleted" });
    await screen.findByText("@@ -1,2 +0,0 @@");
    const region = screen.getByRole("region");
    expect(region.querySelectorAll(".bg-red-500\\/10").length).toBe(2);
    expect(region.querySelectorAll(".bg-green-500\\/10").length).toBe(0);
  });

  it("shows Loading… first and then an error as an alert", async () => {
    mockCommands({ file_diff: () => Promise.reject("git failed") });
    show({ path: "a.ts", status: "modified" });
    screen.getByText("Loading…");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("git failed");
    expect(alert.className).toContain("text-destructive");
  });

  it("says so when the diff has no text changes", async () => {
    mockCommands({ file_diff: () => "" });
    show({ path: "img.png", status: "modified" });
    await screen.findByText("No text changes to show. The file is binary or empty, or only its mode changed.");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("keeps the old text while a new file object loads and replaces it on arrival", async () => {
    const next = deferred<string>();
    let answer: Promise<string> | string = DIFF;
    mockCommands({ file_diff: () => answer });
    const { rerender } = show({ path: "a.ts", status: "modified" });
    await screen.findByText("@@ -1,3 +1,3 @@");
    answer = next.promise;
    rerender(view({ path: "a.ts", status: "modified" }));
    expect(screen.queryByText("Loading…")).toBeNull();
    screen.getByText("@@ -1,3 +1,3 @@");
    await act(async () => next.resolve(REPLACED));
    await screen.findByText("@@ -1,2 +1,2 @@");
    expect(screen.queryByText("@@ -1,3 +1,3 @@")).toBeNull();
  });

  it("keeps the old text and shows the error when a reload fails", async () => {
    let answer: Promise<string> | string = DIFF;
    mockCommands({ file_diff: () => answer });
    const { rerender } = show({ path: "a.ts", status: "modified" });
    await screen.findByText("@@ -1,3 +1,3 @@");
    answer = Promise.reject("git failed");
    rerender(view({ path: "a.ts", status: "modified" }));
    await screen.findByRole("alert");
    screen.getByText("git failed");
    screen.getByText("@@ -1,3 +1,3 @@");
  });

  it("shows Loading… for a new path and ignores the stale answer", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const pending = [first.promise, second.promise];
    mockCommands({ file_diff: () => pending.shift() });
    const { rerender } = show({ path: "a.ts", status: "modified" });
    rerender(view({ path: "b.ts", status: "modified" }));
    await act(async () => first.resolve(DIFF));
    screen.getByText("Loading…");
    expect(screen.queryByText("@@ -1,3 +1,3 @@")).toBeNull();
    await act(async () => second.resolve(REPLACED));
    await screen.findByText("@@ -1,2 +1,2 @@");
  });

  it("cuts a long diff and says how many lines are shown", async () => {
    const lines = Array.from({ length: 5001 }, (_, i) => `+line ${i}`);
    mockCommands({ file_diff: () => ["@@ -0,0 +1,5001 @@", ...lines, ""].join("\n") });
    show({ path: "big.ts", status: "modified" });
    await screen.findByText(/First 5000 of 5001 lines\./);
    screen.getByText(/Open the file in the editor to see the rest\./);
    expect(screen.queryByText("line 5000")).toBeNull();
  }, LONG_DIFF_TIMEOUT_MS);

  it("leaves out the editor sentence for a deleted file", async () => {
    const lines = Array.from({ length: 5001 }, (_, i) => `-line ${i}`);
    mockCommands({ file_diff: () => ["@@ -1,5001 +0,0 @@", ...lines, ""].join("\n") });
    show({ path: "big.ts", status: "deleted" });
    const note = await screen.findByText(/First 5000 of 5001 lines\./);
    expect(note.textContent).not.toContain("editor");
  }, LONG_DIFF_TIMEOUT_MS);

  it("warns about bidirectional control characters and keeps the diff", async () => {
    mockCommands({ file_diff: () => ["@@ -1 +1 @@", "-a", "+a\u202Eb", ""].join("\n") });
    show({ path: "a.ts", status: "modified" });
    await waitFor(() => screen.getByText(/bidirectional control characters/));
    screen.getByRole("region");
  });
});
