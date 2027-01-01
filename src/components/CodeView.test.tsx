// Tests of the content, the line jump and the reload of CodeView.
import { render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import CodeView from "@/components/CodeView";
import { EMPTY_FS, recordChange } from "@/lib/fsChanges";
import { makeRepoChanged } from "@/test/fixtures";
import { callsOf, deferred, mockCommands, queued } from "@/test/ipc";

const codeToHtml = vi.hoisted(() =>
  vi.fn(
    async (_text: string, _options: { lang: string }) =>
      '<pre><span class="line">one</span>\n<span class="line">two</span></pre>',
  ),
);
vi.mock("shiki", () => ({ codeToHtml }));

const view = (props: Partial<ComponentProps<typeof CodeView>> = {}) => (
  <CodeView repoPath="/repo" path="a.ts" commit={null} visible fs={EMPTY_FS} {...props} />
);

describe("CodeView content", () => {
  it.each([
    ["AGENTS.md", "markdown"],
    ["rule.mdc", "markdown"],
    [".mcp.json", "json"],
    ["config.toml", "toml"],
  ])("highlights %s as %s", async (path, lang) => {
    mockCommands({ read_file: () => "one\ntwo" });
    render(view({ path }));
    await screen.findByText("two");
    expect(codeToHtml.mock.lastCall?.[1].lang).toBe(lang);
  });

  it.each([
    { length: 200_000, lang: "json" },
    { length: 200_001, lang: "text" }, // the colors would block the window
  ])("highlights a file of $length characters as $lang", async ({ length, lang }) => {
    mockCommands({ read_file: () => "x".repeat(length) });
    render(view({ path: "data.json" }));
    await screen.findByText("two");
    expect(codeToHtml.mock.lastCall?.[1].lang).toBe(lang);
  });

  it("wraps long lines only with the wrap prop", async () => {
    mockCommands({ read_file: () => "one\ntwo" });
    const { rerender } = render(view());
    const box = (await screen.findByText("two")).closest("div");
    expect(box?.className).toContain("[&_pre]:w-max");
    expect(box?.className).not.toContain("whitespace-pre-wrap");
    rerender(view({ wrap: true }));
    expect(box?.className).toContain("[&_pre]:whitespace-pre-wrap");
    expect(box?.className).not.toContain("[&_pre]:w-max");
  });

  it("reports a read error as an alert", async () => {
    mockCommands({ read_file: () => Promise.reject("no access") });
    render(view());
    expect((await screen.findByRole("alert")).textContent).toBe("no access");
  });

  it("names an empty file", async () => {
    mockCommands({ read_file: () => "" });
    render(view());
    await screen.findByText("This file is empty.");
  });
});

describe("CodeView jump", () => {
  it("scrolls again for a new jump to the same line", async () => {
    mockCommands({ read_file: () => "one\ntwo" });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const first = { line: 2 };
    const { rerender } = render(view({ jump: first }));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    rerender(view({ jump: first }));
    expect(scroll).toHaveBeenCalledTimes(1);
    rerender(view({ jump: { line: 2 } }));
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(screen.getByText("two").classList.contains("bg-amber-500/15")).toBe(true);
  });
});

describe("CodeView reload", () => {
  const changed = recordChange(EMPTY_FS, makeRepoChanged({ paths: ["a.ts"] }));

  it("reloads a visible view after a change of its file", async () => {
    const calls = mockCommands({ read_file: () => "one\ntwo" });
    const { rerender } = render(view({ visible: false }));
    await screen.findByText("two");
    rerender(view({ fs: changed, visible: false }));
    expect(callsOf(calls, "read_file")).toHaveLength(1);
    rerender(view({ fs: changed }));
    await waitFor(() => expect(callsOf(calls, "read_file")).toHaveLength(2));
  });

  it("reloads after a change of a folder that holds its file", async () => {
    const calls = mockCommands({ read_file: () => "one\ntwo" });
    const path = "src/a.ts";
    const { rerender } = render(view({ path }));
    await screen.findByText("two");
    rerender(view({ path, fs: recordChange(EMPTY_FS, makeRepoChanged({ paths: ["src"], structural: true })) }));
    await waitFor(() => expect(callsOf(calls, "read_file")).toHaveLength(2));
  });

  it("keeps the old text while it reloads", async () => {
    const first = deferred<string>();
    const reload = deferred<string>();
    const calls = mockCommands({ read_file: queued([first, reload]) });
    first.resolve("one\ntwo");
    const { rerender } = render(view());
    await screen.findByText("two");
    rerender(view({ fs: changed }));
    await waitFor(() => expect(callsOf(calls, "read_file")).toHaveLength(2));
    expect(screen.queryByText("Loading…")).toBeNull();
    screen.getByText("two");
    reload.resolve("one\ntwo");
  });

  it("does not repeat the jump after a reload", async () => {
    const calls = mockCommands({ read_file: () => "one\ntwo" });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const jump = { line: 2 };
    const { rerender } = render(view({ jump }));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    rerender(view({ jump, fs: changed }));
    await waitFor(() => expect(callsOf(calls, "read_file")).toHaveLength(2));
    // The reload ends when the highlight of the old text goes away.
    await waitFor(() => expect(screen.getByText("two").classList.contains("bg-amber-500/15")).toBe(false));
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});

describe("CodeView language by extension", () => {
  it.each([
    ["A.TS", "typescript"],
    ["README.Md", "markdown"],
    // a name of an Object.prototype member is not a known extension
    ["constructor", "text"],
    ["a.constructor", "text"],
  ])("highlights %s as %s", async (path, lang) => {
    mockCommands({ read_file: () => "one\ntwo" });
    render(view({ path }));
    await screen.findByText("two");
    expect(codeToHtml.mock.lastCall?.[1].lang).toBe(lang);
  });
});
