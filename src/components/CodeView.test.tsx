// Test of the line jump of CodeView.
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CodeView from "@/components/CodeView";
import { mockCommands } from "@/test/ipc";

vi.mock("shiki", () => ({
  codeToHtml: async () => '<pre><span class="line">one</span>\n<span class="line">two</span></pre>',
}));

describe("CodeView jump", () => {
  it("scrolls again for a new jump to the same line", async () => {
    mockCommands({ read_file: () => "one\ntwo" });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const view = (jump: { line: number }) => <CodeView repoPath="/repo" path="a.ts" jump={jump} commit={null} />;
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
