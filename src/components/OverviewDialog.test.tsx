// Tests of OverviewDialog.tsx: the initial file selection, its limits and what Generate sends. generate_overview is mocked.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import OverviewDialog from "@/components/OverviewDialog";
import { callsOf, mockCommands } from "@/test/ipc";
import type { DocFile, OverviewInfo } from "@/types";

const doc = (path: string, suggested = false, size = 100): DocFile => ({ path, suggested, size });
const lastRun = (files: string[]): OverviewInfo => ({ generatedAt: "2026-12-18T00:00:00Z", files });

// A repo root per test: the running state of an operation is module state.
function show(root: string, docs: DocFile[], overview: OverviewInfo | null = null) {
  const calls = mockCommands({ generate_overview: () => lastRun([]) });
  render(
    <OverviewDialog
      repo={{ root, name: "repo", commit: null, projects: [], agentContext: [], docs }}
      overview={overview}
      onGenerated={() => {}}
      onClose={() => {}}
    />,
  );
  return () => callsOf(calls, "generate_overview").map((c) => c.args);
}

const boxes = () => screen.getAllByRole<HTMLInputElement>("checkbox");
const checked = () => boxes().map((box) => box.checked);
const generate = () => screen.getByRole<HTMLButtonElement>("button", { name: /^(Generate|Regenerate)$/ });
const clickGenerate = () => act(async () => fireEvent.click(generate()));

describe("OverviewDialog selection", () => {
  it("starts with the files of the last run that still exist and sends them", async () => {
    const sent = show("/last", [doc("a.md", true), doc("b.md")], lastRun(["b.md", "gone.md"]));
    expect(checked()).toEqual([false, true]);
    await clickGenerate();
    expect(sent()).toEqual([expect.objectContaining({ repoPath: "/last", files: ["b.md"], infer: false })]);
  });

  it("starts with the suggested files when no file of the last run remains", () => {
    show("/gone", [doc("a.md", true), doc("b.md")], lastRun(["gone.md"]));
    expect(checked()).toEqual([true, false]);
  });

  it("allows five files at most", () => {
    show("/limit", [1, 2, 3, 4, 5, 6, 7].map((n) => doc(`${n}.md`, true)));
    expect(checked()).toEqual([true, true, true, true, true, false, false]);
    expect(boxes().map((box) => box.disabled)).toEqual([false, false, false, false, false, true, true]);
    fireEvent.click(boxes()[0]);
    expect(boxes().map((box) => box.disabled)).toEqual([false, false, false, false, false, false, false]);
  });

  it("leaves out a suggested file that would exceed the token budget", () => {
    const sizes = [300_000, 200_000, 100_000, 4, 4];
    show("/over", sizes.map((size, n) => doc(`${n}.md`, true, size)));
    expect(checked()).toEqual([true, false, true, false, false]);
    expect(generate().disabled).toBe(false);
  });

  it.each([
    { size: 400_000, disabled: false }, // 100 000 tokens, the budget
    { size: 400_004, disabled: true },
  ])("disables Generate for $size bytes: $disabled", ({ size, disabled }) => {
    show(`/budget-${size}`, [doc("a.md", true, size)]);
    expect(generate().disabled).toBe(disabled);
  });

  it("asks for an inferred overview of a repo without docs", async () => {
    const sent = show("/nodocs", []);
    await clickGenerate();
    expect(sent()).toEqual([expect.objectContaining({ repoPath: "/nodocs", files: [], infer: true })]);
  });
});
