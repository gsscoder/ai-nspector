// Tests of OverviewDialog.tsx: the initial file selection, its limits, the AI suggestion and what Generate sends.
// generate_overview and suggest_overview_files are mocked.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it } from "vitest";
import OverviewDialog from "@/components/OverviewDialog";
import { callsOf, deferred, mockCommands, queued, type CommandHandler } from "@/test/ipc";
import type { DocFile, OverviewInfo } from "@/types";

const doc = (path: string, suggested = false, size = 100): DocFile => ({ path, suggested, size });
const lastRun = (files: string[]): OverviewInfo => ({ generatedAt: "2026-12-18T00:00:00Z", files });

interface Options {
  overview?: OverviewInfo;
  suggest?: CommandHandler;
}

// A repo root per test: the running state of an operation is module state.
async function show(root: string, docs: DocFile[], { overview, suggest = () => null }: Options = {}) {
  const calls = mockCommands({ generate_overview: () => lastRun([]), suggest_overview_files: suggest, cancel_operation: () => null });
  const { unmount } = await act(async () =>
    render(
      <StrictMode>
        <OverviewDialog
          repo={{ root, name: "repo", commit: null, projects: [], agentContext: [], docs }}
          overview={overview ?? null}
          onGenerated={() => {}}
          onClose={() => {}}
        />
      </StrictMode>,
    ),
  );
  const argsOf = (cmd: string) => () => callsOf(calls, cmd).map((c) => c.args);
  return {
    sent: argsOf("generate_overview"),
    suggested: argsOf("suggest_overview_files"),
    cancelled: argsOf("cancel_operation"),
    close: () => act(async () => unmount()),
  };
}

const boxes = () => screen.getAllByRole<HTMLInputElement>("checkbox");
const checked = () => boxes().map((box) => box.checked);
const generate = () => screen.getByRole<HTMLButtonElement>("button", { name: /^(Generate|Regenerate)$/ });
const clickGenerate = () => act(async () => fireEvent.click(generate()));
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => act(async () => fireEvent.click(button(name)));
const listed = () => screen.getAllByTitle(/\.md$/).map((entry) => entry.title);

describe("OverviewDialog selection", () => {
  it("starts with the files of the last run that still exist and sends them", async () => {
    const { sent } = await show("/last", [doc("a.md", true), doc("b.md")], { overview: lastRun(["b.md", "gone.md"]) });
    expect(checked()).toEqual([false, true]);
    await clickGenerate();
    expect(sent()).toEqual([expect.objectContaining({ repoPath: "/last", files: ["b.md"], infer: false })]);
  });

  it("starts with the suggested files when no file of the last run remains", async () => {
    await show("/gone", [doc("a.md", true), doc("b.md")], { overview: lastRun(["gone.md"]) });
    expect(checked()).toEqual([true, false]);
  });

  it("allows five files at most", async () => {
    await show("/limit", [1, 2, 3, 4, 5, 6, 7].map((n) => doc(`${n}.md`, true)));
    expect(checked()).toEqual([true, true, true, true, true, false, false]);
    expect(boxes().map((box) => box.disabled)).toEqual([false, false, false, false, false, true, true]);
    fireEvent.click(boxes()[0]);
    expect(boxes().map((box) => box.disabled)).toEqual([false, false, false, false, false, false, false]);
  });

  it("leaves out a suggested file that would exceed the token budget", async () => {
    const sizes = [300_000, 200_000, 100_000, 4, 4];
    await show("/over", sizes.map((size, n) => doc(`${n}.md`, true, size)));
    expect(checked()).toEqual([true, false, true, false, false]);
    expect(generate().disabled).toBe(false);
  });

  it.each([
    { size: 400_000, disabled: false }, // 100 000 tokens, the budget
    { size: 400_004, disabled: true },
  ])("disables Generate for $size bytes: $disabled", async ({ size, disabled }) => {
    await show(`/budget-${size}`, [doc("a.md", true, size)]);
    expect(generate().disabled).toBe(disabled);
  });

  it("asks for an inferred overview of a repo without docs", async () => {
    const { sent, suggested } = await show("/nodocs", []);
    expect(suggested()).toEqual([]);
    await clickGenerate();
    expect(sent()).toEqual([expect.objectContaining({ repoPath: "/nodocs", files: [], infer: true })]);
  });
});

describe("OverviewDialog AI suggestion", () => {
  const docs = [doc("a.md", true), doc("b.md"), doc("c.md")];

  it("checks the picks, lists them first in model order and sends them", async () => {
    const { sent, suggested } = await show("/picks", docs, { suggest: () => ["c.md", "b.md"] });
    expect(suggested()).toEqual([{ repoPath: "/picks", opId: expect.any(Number) }]);
    expect(listed()).toEqual(["c.md", "b.md", "a.md"]);
    expect(checked()).toEqual([true, true, false]);
    await clickGenerate();
    expect(sent()).toEqual([expect.objectContaining({ files: ["c.md", "b.md"] })]);
  });

  it("applies the file limit and the token budget to the picks", async () => {
    const sizes = [300_000, 200_000, 4, 4, 4, 4, 4];
    const names = sizes.map((_, n) => `${n}.md`);
    await show(
      "/pick-limits",
      sizes.map((size, n) => doc(`${n}.md`, false, size)),
      { suggest: () => names },
    );
    expect(checked()).toEqual([true, false, true, true, true, true, false]);
  });

  it.each([
    { answer: null, root: "/null" },
    { answer: ["gone.md"], root: "/unknown" },
  ])("uses the name rules for the answer $answer", async ({ answer, root }) => {
    await show(root, docs, { suggest: () => answer });
    expect(listed()).toEqual(["a.md", "b.md", "c.md"]);
    expect(checked()).toEqual([true, false, false]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("uses the name rules and shows why the call failed", async () => {
    await show("/failed", docs, { suggest: () => Promise.reject("model offline") });
    expect(checked()).toEqual([true, false, false]);
    expect(screen.getByRole("alert").textContent).toBe("The Helper model could not suggest files: model offline");
  });

  it("shows that the call runs and keeps the list usable", async () => {
    const answer = deferred<string[]>();
    await show("/waiting", docs, { suggest: () => answer.promise });
    expect(screen.getByRole("status").textContent).toBe("The Helper model suggests files…");
    expect(button("Select suggested").disabled).toBe(true);
    expect(boxes().map((box) => box.disabled)).toEqual([false, false, false]);
    await act(async () => answer.resolve(["b.md"]));
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("Select suggested").disabled).toBe(false);
  });

  it("cancels the call, ignores its answer and restarts it", async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const { suggested } = await show("/cancel", docs, { suggest: queued([first, second]) });
    await click("Cancel suggestion");
    expect(screen.getByRole("status").textContent).toBe("Suggestion cancelled");
    expect(checked()).toEqual([true, false, false]);
    await act(async () => first.reject("Cancelled"));
    expect(screen.queryByRole("alert")).toBeNull();
    await click("Restart suggestion");
    await act(async () => second.resolve(["b.md"]));
    expect(listed()).toEqual(["b.md", "a.md", "c.md"]);
    expect(suggested()).toHaveLength(2);
  });

  it("keeps the choice and the order of a user who clicks before the answer", async () => {
    const answer = deferred<string[]>();
    const { suggested } = await show("/touched", docs, { suggest: () => answer.promise });
    fireEvent.click(boxes()[1]);
    await act(async () => answer.resolve(["c.md"]));
    expect(listed()).toEqual(["a.md", "b.md", "c.md"]);
    expect(checked()).toEqual([false, true, false]);
    await click("Select suggested");
    expect(listed()).toEqual(["c.md", "a.md", "b.md"]);
    expect(checked()).toEqual([true, false, false]);
    expect(suggested()).toHaveLength(1);
  });

  it("keeps an empty selection when the user clicks None before the answer", async () => {
    const answer = deferred<string[]>();
    await show("/none", docs, { suggest: () => answer.promise });
    await click("None");
    await act(async () => answer.resolve(["c.md"]));
    expect(listed()).toEqual(["a.md", "b.md", "c.md"]);
    expect(checked()).toEqual([false, false, false]);
  });

  it("calls only on Select suggested when a file of the last run exists", async () => {
    const { suggested } = await show("/rerun", docs, { overview: lastRun(["b.md"]), suggest: () => ["c.md"] });
    expect(suggested()).toEqual([]);
    await click("Select suggested");
    expect(listed()).toEqual(["c.md", "a.md", "b.md"]);
    expect(checked()).toEqual([true, false, false]);
    await click("None");
    await click("Select suggested");
    expect(checked()).toEqual([true, false, false]);
    expect(suggested()).toHaveLength(1);
  });
});

describe("OverviewDialog close", () => {
  const docs = [doc("a.md", true)];

  it("cancels a pending suggestion once, and not for the StrictMode remount", async () => {
    // an orphan call keeps the LLM busy; a cancel on the double effect would kill the only call
    const { suggested, cancelled, close } = await show("/close-pending", docs, { suggest: () => deferred<string[]>().promise });
    expect(suggested()).toEqual([{ repoPath: "/close-pending", opId: expect.any(Number) }]);
    expect(cancelled()).toEqual([]);
    await close();
    expect(cancelled()).toEqual([{ opId: expect.any(Number) }]);
    expect(suggested()).toEqual([expect.objectContaining(cancelled()[0])]);
  });

  it("does not cancel an answered suggestion", async () => {
    // there is nothing left to cancel
    const { suggested, cancelled, close } = await show("/close-answered", docs, { suggest: () => ["a.md"] });
    expect(suggested()).toHaveLength(1);
    await close();
    expect(cancelled()).toEqual([]);
  });
});
