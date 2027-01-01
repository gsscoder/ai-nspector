// Tests of the Changes sidebar pane in ChangesPanel.tsx: its states, the flat file list, the open row and onOpen.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ChangesPanel from "@/components/ChangesPanel";
import type { Workspace } from "@/lib/workspaces";
import { makeProject, makeRepo, makeWorkspace } from "@/test/fixtures";
import { deferred, mockCommands, queued } from "@/test/ipc";
import type { Branches, ChangedFile, GitState } from "@/types";

const web = makeProject("web", { files: ["web/src/cart.ts"] });

const gitWith = (files: ChangedFile[], total = files.length): GitState => ({
  branch: "main",
  commit: "abc",
  changes: { total, files },
});

const workspaceWith = (git: Workspace["git"]) =>
  makeWorkspace({ repo: makeRepo({ projects: [web], commit: "abc" }), git });

const renderPanel = (workspace: Workspace | undefined, openPath: string | null = null, onOpen: (path: string) => void = () => {}) =>
  render(
    <ChangesPanel
      workspace={workspace}
      openPath={openPath}
      switching={false}
      onOpen={onOpen}
      onRefresh={() => {}}
      onSwitch={() => {}}
    />,
  );

describe("ChangesPanel states", () => {
  it("says no repo, loading, not a git repo, blocked and no changes", () => {
    const states: [Workspace | undefined, string][] = [
      [undefined, "No repo open"],
      [workspaceWith(undefined), "Loading…"],
      [workspaceWith(null), "Not a git repo"],
      [workspaceWith({ branch: "main", commit: "abc", changes: null }), "This repo defines its own git filter, so the changes are not read."],
      [workspaceWith(gitWith([])), "No changes"],
    ];
    for (const [workspace, text] of states) {
      const { unmount } = renderPanel(workspace);
      screen.getByText(text);
      unmount();
    }
  });

  it("shows the count of a list that the backend cut", () => {
    renderPanel(workspaceWith(gitWith([{ path: "README.md", status: "modified" }], 1500)));
    screen.getByRole("heading", { name: "Changes" });
    screen.getByText("1500");
    screen.getByText("First 1 of 1500 files");
  });
});

describe("ChangesPanel list", () => {
  const files: ChangedFile[] = [
    { path: "web/src/cart.ts", status: "modified", added: 3, deleted: 1 },
    { path: "web/notes.txt", status: "untracked" },
    { path: "README.md", status: "deleted", added: 0, deleted: 9 },
  ];

  it("lists every changed file in one flat list, with status and line counts", () => {
    renderPanel(workspaceWith(gitWith(files)));
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("button")?.title)).toEqual([
      "web/src/cart.ts",
      "web/notes.txt",
      "README.md",
    ]);
    const row = screen.getByTitle("web/src/cart.ts");
    within(row).getByRole("img", { name: "Modified" });
    expect(row.textContent).toContain("cart.ts");
    expect(row.textContent).toContain("web/src");
    expect(row.textContent).toContain("+3");
    expect(row.textContent).toContain("−1");
    within(screen.getByTitle("web/notes.txt")).getByRole("img", { name: "Untracked" });
    within(screen.getByTitle("README.md")).getByRole("img", { name: "Deleted" });
  });

  it("sums the added and deleted lines of the listed files", () => {
    renderPanel(workspaceWith(gitWith(files)));
    const total = screen.getByText("−10").parentElement;
    expect(total?.textContent).toBe("+3 −10");
  });
});

describe("ChangesPanel open row", () => {
  const files: ChangedFile[] = [
    { path: "web/a.ts", status: "modified" },
    { path: "web/b.ts", status: "modified" },
  ];

  it("reports the path of the clicked row", () => {
    const onOpen = vi.fn();
    renderPanel(workspaceWith(gitWith(files)), null, onOpen);
    fireEvent.click(screen.getByTitle("web/b.ts"));
    expect(onOpen).toHaveBeenCalledWith("web/b.ts");
  });

  it("marks only the open row as current and gives every row a focus id", () => {
    renderPanel(workspaceWith(gitWith(files)), "web/a.ts");
    expect(screen.getByTitle("web/a.ts").getAttribute("aria-current")).toBe("true");
    expect(screen.getByTitle("web/b.ts").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTitle("web/a.ts").getAttribute("data-focus-id")).toBe("change:web/a.ts");
    expect(screen.getByTitle("web/b.ts").getAttribute("data-focus-id")).toBe("change:web/b.ts");
  });
});

describe("ChangesPanel branch menu", () => {
  const panel = (root: string) => (
    <ChangesPanel
      workspace={makeWorkspace({ repo: makeRepo({ root }), git: gitWith([]) })}
      openPath={null}
      switching={false}
      onOpen={() => {}}
      onRefresh={() => {}}
      onSwitch={() => {}}
    />
  );
  // A full pointer press, as Base UI opens its popups on the pointer events.
  const pressTrigger = () =>
    act(async () => {
      const trigger = screen.getByRole("combobox", { name: "Branch" });
      fireEvent.pointerDown(trigger);
      fireEvent.mouseDown(trigger);
      fireEvent.pointerUp(trigger);
      fireEvent.mouseUp(trigger);
      fireEvent.click(trigger);
    });

  it("does not list the branches of the previous repo after a repo switch", async () => {
    // a pick from a stale list would switch the new repo to a branch of the old one
    const first = deferred<Branches>();
    const second = deferred<Branches>();
    mockCommands({ list_branches: queued([first, second]) });
    const { rerender } = render(panel("/shop"));
    await pressTrigger();
    await act(async () => first.resolve({ local: ["shop-only"], remote: [] }));
    screen.getByRole("option", { name: "shop-only" });
    await act(async () => fireEvent.keyDown(screen.getByRole("combobox", { name: "Search branches" }), { key: "Escape" }));

    rerender(panel("/blog"));
    await pressTrigger();

    // the answer for the new repo is still pending
    screen.getByText("Loading branches…");
    expect(screen.queryByRole("option", { name: "shop-only" })).toBeNull();
  });
});
