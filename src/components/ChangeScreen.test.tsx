// Tests of ChangeScreen.tsx: the header by status, Open in editor, Close and the states without a file.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ChangeScreen from "@/components/ChangeScreen";
import { EMPTY_FS } from "@/lib/fsChanges";
import type { Workspace } from "@/lib/workspaces";
import { callsOf, mockCommands } from "@/test/ipc";
import type { ChangedFile, GitState } from "@/types";

const DIFF = ["@@ -1,2 +1,2 @@", " keep", "-old", "+new", ""].join("\n");

const gitWith = (files: ChangedFile[]): GitState => ({
  branch: "main",
  commit: "abc",
  changes: { total: files.length, files },
});

function workspaceWith(git: Workspace["git"]): Workspace {
  return {
    repo: { root: "/repo", name: "repo", projects: [], docs: [], agentContext: [], commit: "abc" },
    git,
    overviewState: undefined,
    overviewNoticeDismissed: false,
    projectId: null,
    moduleId: null,
    modules: {},
    visitedProjects: [],
    visitedModules: [],
    tabs: {},
    files: {},
    flows: {},
    checkedModules: {},
    checkedFiles: {},
    selectedAnalyses: {},
    diffPath: null,
    contextPath: null,
    fs: EMPTY_FS,
  };
}

const show = (git: Workspace["git"], path: string, onClose: () => void = () => {}) =>
  render(<ChangeScreen workspace={workspaceWith(git)} path={path} onClose={onClose} />);

describe("ChangeScreen", () => {
  it("shows the name, folder, status, line counts and the diff of a modified file", async () => {
    mockCommands({ file_diff: () => DIFF });
    show(gitWith([{ path: "web/a.ts", status: "modified", added: 4, deleted: 2 }]), "web/a.ts");
    screen.getByText("a.ts");
    screen.getByText("web");
    screen.getByText("Modified");
    screen.getByText("+4");
    screen.getByText("−2");
    await screen.findByText("@@ -1,2 +1,2 @@");
  });

  it("omits the line counts of an untracked file", async () => {
    mockCommands({ read_file: () => "one\n" });
    show(gitWith([{ path: "a.ts", status: "untracked" }]), "a.ts");
    screen.getByText("Untracked");
    expect(screen.queryByText(/^\+\d/)).toBeNull();
    await screen.findByRole("region", { name: "Changes in a.ts" });
  });

  it("gives a deleted file no Open in editor", async () => {
    mockCommands({ file_diff: () => DIFF });
    show(gitWith([{ path: "a.ts", status: "deleted", added: 0, deleted: 2 }]), "a.ts");
    expect(screen.queryByRole("button", { name: "Open in editor" })).toBeNull();
    await screen.findByText("@@ -1,2 +1,2 @@");
  });

  it("opens the file in the editor and shows a failure", async () => {
    const calls = mockCommands({
      file_diff: () => DIFF,
      open_in_editor: () => Promise.reject("no editor"),
      "plugin:opener|reveal_item_in_dir": () => Promise.reject("no editor"),
    });
    show(gitWith([{ path: "a.ts", status: "modified" }]), "a.ts");
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    await waitFor(() => screen.getByText("Cannot open the file: no editor"));
    expect(callsOf(calls, "open_in_editor").length).toBe(1);
  });

  it("closes with the Close diff button", async () => {
    mockCommands({ file_diff: () => DIFF });
    const onClose = vi.fn();
    show(gitWith([{ path: "a.ts", status: "modified" }]), "a.ts", onClose);
    fireEvent.click(screen.getByRole("button", { name: "Close diff" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await screen.findByText("@@ -1,2 +1,2 @@");
  });

  it("says the file has no changes when it left the list, and loading while git is unknown", () => {
    const { unmount } = show(gitWith([]), "a.ts");
    screen.getByText("This file has no changes.");
    screen.getByRole("button", { name: "Close diff" });
    unmount();
    show(undefined, "a.ts");
    screen.getByText("Loading…");
  });

  it("says the changes are not available when git blocks the status", () => {
    show({ branch: "main", commit: "abc", changes: null }, "a.ts");
    screen.getByText("The changes are not available.");
    expect(screen.queryByText("This file has no changes.")).toBeNull();
  });
});
