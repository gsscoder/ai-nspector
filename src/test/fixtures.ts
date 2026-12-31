import { ALL_CONFIRMATIONS } from "@/lib/confirmations";
import { EMPTY_FS } from "@/lib/fsChanges";
import type { Workspace } from "@/lib/workspaces";
import type { SettingsView } from "@/settingsApi";
import type { AgentFile, ModulesFile, Project, Repo, RepoChanged, Report, SessionUi } from "@/types";

// A saved report with one analyzed module; tests override what they check.
export function makeReport(overrides: Partial<Report> & Pick<Report, "id">): Report {
  return {
    projectId: "app",
    kind: "modules",
    analysis: "slop",
    model: "test-model",
    createdAt: "2026-12-18T10:00:00Z",
    cancelled: false,
    durationSecs: 1,
    requested: 1,
    cacheKey: "abc123",
    modules: [{ moduleId: "core", moduleName: "Core", status: "done", text: "finding", error: null, paths: [] }],
    agentPrompt: null,
    agentPromptEdited: false,
    outdated: false,
    saveError: null,
    ...overrides,
  };
}

export function makeProject(id: string, overrides: Partial<Project> = {}): Project {
  return {
    id,
    name: id,
    root: id,
    language: "typescript",
    languages: ["typescript"],
    role: "frontend",
    frameworks: [],
    files: [],
    sample: false,
    ...overrides,
  };
}

export function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return { root: "/repo", name: "repo", commit: null, projects: [], docs: [], agentContext: [], ...overrides };
}

// A workspace right after its repo opened; tests override the state they check.
export function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    repo: makeRepo(),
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
    ...overrides,
  };
}

export function makeAgentFile(path: string, overrides: Partial<AgentFile> = {}): AgentFile {
  return { path, source: path, group: "instructions", size: 400, atStart: false, local: false, ...overrides };
}

export function makeModulesFile(overrides: Partial<ModulesFile> = {}): ModulesFile {
  return {
    project: "app",
    cacheKey: "k",
    model: "m",
    generatedAt: "2026-12-18T00:00:00Z",
    outdated: false,
    modules: [],
    ...overrides,
  };
}

export function makeRepoChanged(overrides: Partial<RepoChanged> = {}): RepoChanged {
  return { root: "/repo", paths: [], all: false, git: false, structural: false, ...overrides };
}

export function makeSession(overrides: Partial<SessionUi> = {}): SessionUi {
  return { openRepos: [], settingsOpen: false, rightSidebar: { open: false, pane: "tasks" }, tasks: [], ...overrides };
}

export function makeSettingsView(overrides: Partial<SettingsView> = {}): SettingsView {
  return {
    roles: { core: null, helper: null },
    configs: [],
    general: { aiCategoryNames: false, aiDocSuggestions: false },
    confirmations: ALL_CONFIRMATIONS,
    ...overrides,
  };
}
