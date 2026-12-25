// Tests of the agent context segment and its menu item in TitlePath.tsx.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import TitlePath from "@/components/TitlePath";
import { EMPTY_FS } from "@/lib/fsChanges";
import type { Workspace } from "@/lib/workspaces";
import type { AgentFile, Project } from "@/types";

const web: Project = {
  id: "web",
  name: "web",
  root: "web",
  language: "typescript",
  languages: ["typescript"],
  role: "frontend",
  frameworks: [],
  files: [],
  sample: false,
};

const agentFile = (path: string): AgentFile => ({
  path,
  source: path,
  group: "instructions",
  size: 100,
  atStart: true,
  local: false,
});

const FILES = [agentFile("AGENTS.md"), agentFile("CLAUDE.md")];

function show({
  projects = [web],
  agentContext = FILES,
  covered = false,
  ...location
}: Partial<Pick<Workspace, "projectId" | "contextPath">> & {
  projects?: Project[];
  agentContext?: AgentFile[];
  covered?: boolean;
}) {
  const workspace: Workspace = {
    repo: { root: "/repo", name: "repo", projects, docs: [], agentContext, commit: null },
    git: undefined,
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
    ...location,
  };
  const onNavigate = vi.fn();
  const onOpenContext = vi.fn();
  render(
    <TitlePath
      workspace={workspace}
      openRepos={[workspace]}
      covered={covered}
      onNavigate={onNavigate}
      onOpenContext={onOpenContext}
      onActivate={() => {}}
      onCloseRepo={() => {}}
    />,
  );
  return { onNavigate, onOpenContext };
}

const click = (element: HTMLElement) => act(async () => fireEvent.click(element));

describe("TitlePath agent context", () => {
  it("opens the first agent file from the project menu", async () => {
    // a repo with one project opens on that project, so the card on the repo screen is not visible
    const { onOpenContext } = show({ projectId: "web" });
    await click(screen.getByTitle("web"));
    await click(screen.getByRole("menuitem", { name: "Agent context" }));
    expect(onOpenContext).toHaveBeenCalledExactlyOnceWith("AGENTS.md");
  });

  it("hides the menu item without agent files", async () => {
    show({ projectId: "web", agentContext: [] });
    await click(screen.getByTitle("web"));
    screen.getByRole("menuitemcheckbox", { name: /^web/ });
    expect(screen.queryByRole("menuitem", { name: "Agent context" })).toBeNull();
  });

  it("shows the screen as the current segment, with the projects as its menu", async () => {
    const { onNavigate } = show({ contextPath: "CLAUDE.md" });
    const segment = screen.getByTitle("Agent context");
    expect(segment.getAttribute("aria-current")).toBe("page");
    expect(screen.getByTitle("repo").getAttribute("aria-current")).toBeNull();
    await click(segment);
    await click(screen.getByRole("menuitemcheckbox", { name: /^web/ }));
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("web");
  });

  it("returns to the open file when a diff covers the screen", async () => {
    const { onOpenContext } = show({ contextPath: "CLAUDE.md", covered: true });
    const segment = screen.getByTitle("Agent context");
    expect(segment.getAttribute("aria-current")).toBeNull();
    await click(segment);
    expect(onOpenContext).toHaveBeenCalledExactlyOnceWith("CLAUDE.md");
  });

  it("has no project menu in a repo without projects", () => {
    show({ projects: [], contextPath: "AGENTS.md" });
    expect(screen.getByTitle("Agent context").getAttribute("aria-haspopup")).toBeNull();
  });
});
