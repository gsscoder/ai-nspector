// Tests of the Source | Diff dialog in ChangeDialog.tsx: the modes by status and Open in editor.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ChangeDialog from "@/components/ChangeDialog";
import { callsOf, mockCommands } from "@/test/ipc";
import type { ChangedFile } from "@/types";

vi.mock("@/components/CodeView", () => ({
  default: ({ path, content }: { path: string; content?: string }) => <p>{`code ${content ?? "file"} ${path}`}</p>,
}));

const show = (file: ChangedFile) =>
  render(<ChangeDialog repoRoot="/repo" commit="abc" file={file} onClose={() => {}} />);

describe("ChangeDialog", () => {
  it("opens a modified file on Diff and switches to Source", () => {
    show({ path: "a.ts", status: "modified" });
    screen.getByText("code diff a.ts");
    expect(screen.getByRole("button", { name: "Diff" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    screen.getByText("code file a.ts");
  });

  it("gives a deleted file only Diff and no Open in editor", () => {
    show({ path: "a.ts", status: "deleted" });
    screen.getByText("code diff a.ts");
    expect(screen.queryByRole("button", { name: "Source" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in editor" })).toBeNull();
  });

  it("gives an untracked file only Source", () => {
    show({ path: "a.ts", status: "untracked" });
    screen.getByText("code file a.ts");
    expect(screen.queryByRole("button", { name: "Diff" })).toBeNull();
  });

  it("opens the file in the editor and shows a failure", async () => {
    const calls = mockCommands({
      open_in_editor: () => Promise.reject("no editor"),
      "plugin:opener|reveal_item_in_dir": () => Promise.reject("no editor"),
    });
    show({ path: "a.ts", status: "added" });
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    await waitFor(() => screen.getByText("Cannot open the file: no editor"));
    expect(callsOf(calls, "open_in_editor").length).toBe(1);
  });
});
