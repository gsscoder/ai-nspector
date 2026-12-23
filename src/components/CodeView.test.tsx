// Tests of the line jump and the reload of CodeView.
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CodeView from "@/components/CodeView";
import { EMPTY_FS, recordChange } from "@/lib/fsChanges";
import { callsOf, deferred, mockCommands, queued } from "@/test/ipc";

vi.mock("shiki", () => ({
  codeToHtml: async () => '<pre><span class="line">one</span>\n<span class="line">two</span></pre>',
}));

describe("CodeView jump", () => {
  it("scrolls again for a new jump to the same line", async () => {
    mockCommands({ read_file: () => "one\ntwo" });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const view = (jump: { line: number }) => <CodeView repoPath="/repo" path="a.ts" jump={jump} commit={null} visible fs={EMPTY_FS} />;
    const first = { line: 2 };
    const { rerender } = render(view(first));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    rerender(view(first));
    expect(scroll).toHaveBeenCalledTimes(1);
    rerender(view({ line: 2 }));
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(screen.getByText("two").classList.contains("bg-amber-500/15")).toBe(true);
  });
});

describe("CodeView reload", () => {
  const changed = recordChange(EMPTY_FS, { root: "/repo", paths: ["a.ts"], all: false, git: false, structural: false });

  it("reloads a visible view after a change of its file", async () => {
    const calls = mockCommands({ read_file: () => "one\ntwo" });
    const view = (fs: typeof EMPTY_FS, visible: boolean) => (
      <CodeView repoPath="/repo" path="a.ts" commit={null} visible={visible} fs={fs} />
    );
    const { rerender } = render(view(EMPTY_FS, false));
    await screen.findByText("two");
    rerender(view(changed, false));
    expect(callsOf(calls, "read_file")).toHaveLength(1);
    rerender(view(changed, true));
    await waitFor(() => expect(callsOf(calls, "read_file")).toHaveLength(2));
  });

  it("reloads after a change of a folder that holds its file", async () => {
    const calls = mockCommands({ read_file: () => "one\ntwo" });
    const view = (fs: typeof EMPTY_FS) => <CodeView repoPath="/repo" path="src/a.ts" commit={null} visible fs={fs} />;
    const { rerender } = render(view(EMPTY_FS));
    await screen.findByText("two");
    rerender(view(recordChange(EMPTY_FS, { root: "/repo", paths: ["src"], all: false, git: false, structural: true })));
    await waitFor(() => expect(callsOf(calls, "read_file")).toHaveLength(2));
  });

  it("keeps the old text while it reloads", async () => {
    const first = deferred<string>();
    const reload = deferred<string>();
    const calls = mockCommands({ read_file: queued([first, reload]) });
    first.resolve("one\ntwo");
    const view = (fs: typeof EMPTY_FS) => <CodeView repoPath="/repo" path="a.ts" commit={null} visible fs={fs} />;
    const { rerender } = render(view(EMPTY_FS));
    await screen.findByText("two");
    rerender(view(changed));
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
    const view = (fs: typeof EMPTY_FS) => <CodeView repoPath="/repo" path="a.ts" jump={jump} commit={null} visible fs={fs} />;
    const { rerender } = render(view(EMPTY_FS));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    rerender(view(changed));
    await waitFor(() => expect(callsOf(calls, "read_file")).toHaveLength(2));
    // The reload ends when the highlight of the old text goes away.
    await waitFor(() => expect(screen.getByText("two").classList.contains("bg-amber-500/15")).toBe(false));
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});
