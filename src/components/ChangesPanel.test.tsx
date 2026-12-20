// Tests of the Changes sidebar pane in ChangesPanel.tsx: its states, the flat file list and the dialog.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ChangesPanel from "@/components/ChangesPanel";
import type { Workspace } from "@/lib/workspaces";
import type { ChangedFile, GitState, Project } from "@/types";

vi.mock("@/components/CodeView", () => ({
  default: ({ path, content }: { path: string; content?: string }) => <p>{`code ${content ?? "file"} ${path}`}</p>,
}));

const web: Project = {
  id: "web",
  name: "web",
  language: "typescript",
  languages: ["typescript"],
  role: "frontend",
  frameworks: [],
  root: "web",
  files: ["web/src/cart.ts"],
  sample: false,
};

const gitWith = (files: ChangedFile[], total = files.length): GitState => ({
  branch: "main",
  commit: "abc",
  changes: { total, files },
});

function workspaceWith(git: Workspace["git"]): Workspace {
  return {
    repo: { root: "/repo", name: "repo", projects: [web], docs: [], commit: "abc" },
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
  };
}

const renderPanel = (workspace: Workspace | undefined) =>
  render(<ChangesPanel workspace={workspace} switching={false} onRefresh={() => {}} onSwitch={() => {}} />);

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

describe("ChangesPanel dialog", () => {
  it("opens the diff of a file and closes", () => {
    renderPanel(workspaceWith(gitWith([{ path: "web/a.ts", status: "modified" }])));
    fireEvent.click(screen.getByTitle("web/a.ts"));
    screen.getByText("code diff web/a.ts");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("code diff web/a.ts")).toBeNull();
  });
});
