import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { invokeSettings } from "@/lib/settingsQueue";
import type {
  AnalysisInfo,
  BranchKind,
  Branches,
  FlowsFile,
  GitState,
  ModuleRelation,
  ModulesFile,
  OverviewInfo,
  OverviewState,
  ProjectAnalysisProgress,
  Report,
  ReportList,
  PromptStats,
  Repo,
  RepoChanged,
  Category,
  FileMetrics,
  RepoEntry,
  RepoHead,
  ReposView,
  SidebarItem,
} from "@/types";

export const openRepo = (path: string) => invoke<Repo>("open_repo", { path });

/** Scans an open repo again; unlike `openRepo` it never adds the repo to the list. */
export const rescanRepo = (path: string) => invoke<Repo>("open_repo", { path, rescan: true });

// Resolves to null when the folder is not in a git repo or git is missing.
export const gitState = (repoPath: string) => invoke<GitState | null>("git_state", { repoPath });

// The branch and the last commit only, without a git status. Resolves to null as gitState does.
export const repoHead = (repoPath: string) => invoke<RepoHead | null>("repo_head", { repoPath });

// The diff of one file against HEAD, as unified diff text.
export const fileDiff = (repoPath: string, path: string) => invoke<string>("file_diff", { repoPath, path });

// One entry per project file.
export const fileMetrics = (repoPath: string, projectId: string) =>
  invoke<FileMetrics[]>("file_metrics", { repoPath, projectId });

export const listBranches = (repoPath: string) => invoke<Branches>("list_branches", { repoPath });

// Runs git switch; never forces. Rejects with the git error text. A remote name is "origin/name".
export const switchBranch = (repoPath: string, kind: BranchKind, name: string) =>
  invoke<void>("switch_branch", { repoPath, kind, name });

export const listRepos = () => invokeSettings<ReposView>("list_repos");

// A blank name restores the folder name.
export const updateRepo = ({ path, name, icon, color }: RepoEntry) =>
  invokeSettings<void>("update_repo", { path, name, icon, color });

export const removeRepo = (path: string) => invokeSettings<void>("remove_repo", { path });

// Names the category "Unnamed x" and moves the repos into it; a category left empty is dropped.
export const createCategory = (paths: string[]) => invokeSettings<Category>("create_category", { paths });

// A null category removes the repo from its category.
export const setRepoCategory = (path: string, category: number | null) =>
  invokeSettings<void>("set_repo_category", { path, category });

// Saves the order and the category members; a category left empty is dropped.
export const arrangeSidebar = (items: SidebarItem[]) => invokeSettings<void>("arrange_sidebar", { items });

export const renameCategory = (id: number, name: string) => invokeSettings<void>("rename_category", { id, name });

export const setCategoryCollapsed = (id: number, collapsed: boolean) =>
  invokeSettings<void>("set_category_collapsed", { id, collapsed });

// Resolves to null when the AI names are off or no LLM is configured; else saves and resolves with the name.
export const nameCategory = (id: number) => invoke<string | null>("name_category", { id });

// Moves name, icon and color to newPath; fails when newPath is not the same repo.
export const relocateRepo = (oldPath: string, newPath: string) =>
  invokeSettings<RepoEntry>("relocate_repo", { oldPath, newPath });

// Resolves to null when the user cancels the dialog.
export const pickFolder = () => open({ directory: true });

export const loadModules = (repoPath: string, projectId: string) =>
  invoke<ModulesFile | null>("load_modules", { repoPath, projectId });

export const generateModules = (repoPath: string, projectId: string, opId: number) =>
  invoke<ModulesFile>("generate_modules", { repoPath, projectId, opId });

export const loadFlows = (repoPath: string, projectId: string) =>
  invoke<FlowsFile | null>("load_flows", { repoPath, projectId });

export const generateFlows = (repoPath: string, projectId: string, opId: number) =>
  invoke<FlowsFile>("generate_flows", { repoPath, projectId, opId });

export const moduleRelations = (repoPath: string, projectId: string) =>
  invoke<ModuleRelation[]>("module_relations", { repoPath, projectId });

export const loadOverview = (repoPath: string) => invoke<OverviewState>("load_overview", { repoPath });

// The docs the Helper model selects, best first; null when the name rules apply.
export const suggestOverviewFiles = (repoPath: string, opId: number) =>
  invoke<string[] | null>("suggest_overview_files", { repoPath, opId });

export const generateOverview = (repoPath: string, files: string[], infer: boolean, opId: number) =>
  invoke<OverviewInfo>("generate_overview", { repoPath, files, infer, opId });

// An unknown id is a no-op.
export const cancelOperation = (opId: number) => invoke<void>("cancel_operation", { opId });

// Returns the unlisten function.
export const onModulesProgress = (cb: (e: { opId: number; stage: string }) => void) =>
  listen<{ opId: number; stage: string }>("modules-progress", (e) => cb(e.payload));

export const listAnalyses = () => invoke<AnalysisInfo[]>("list_analyses");

export const startProjectAnalysis = (
  repoPath: string,
  projectId: string,
  analysisId: string,
  moduleIds: string[],
  opId: number,
  files?: string[],
) => invoke<Report>("start_project_analysis", { repoPath, projectId, analysisId, moduleIds, files, opId });

export const startFlowAnalysis = (repoPath: string, projectId: string, flowId: string, opId: number) =>
  invoke<Report>("start_flow_analysis", { repoPath, projectId, flowId, opId });

export const listReports = (repoPath: string, projectId: string) =>
  invoke<ReportList>("list_reports", { repoPath, projectId });

export const deleteReport = (repoPath: string, projectId: string, reportId: string) =>
  invoke<void>("delete_report", { repoPath, projectId, reportId });

// Also saves the prompt in the report.
export const createAgentPrompt = (repoPath: string, projectId: string, reportId: string, opId: number) =>
  invoke<string>("create_agent_prompt", { repoPath, projectId, reportId, opId });

export const saveAgentPrompt = (repoPath: string, projectId: string, reportId: string, prompt: string) =>
  invoke<void>("save_agent_prompt", { repoPath, projectId, reportId, prompt });

// Returns the unlisten function.
export const onChatDelta = (cb: (e: { opId: number; text: string }) => void) =>
  listen<{ opId: number; text: string }>("chat-delta", (e) => cb(e.payload));

// Returns the unlisten function.
export const onPromptStats = (cb: (e: PromptStats & { opId: number }) => void) =>
  listen<PromptStats & { opId: number }>("prompt-stats", (e) => cb(e.payload));

// Returns the unlisten function.
export const onProjectAnalysisProgress = (cb: (e: ProjectAnalysisProgress & { opId: number }) => void) =>
  listen<ProjectAnalysisProgress & { opId: number }>("project-analysis-progress", (e) => cb(e.payload));

// Watches the repo and replaces the previous watch. The `repo-changed` event reports the changes.
export const watchRepo = (repoPath: string) => invoke<void>("watch_repo", { repoPath });

export const unwatchRepo = () => invoke<void>("unwatch_repo");

// Returns the unlisten function.
export const onRepoChanged = (cb: (e: RepoChanged) => void) =>
  listen<RepoChanged>("repo-changed", (e) => cb(e.payload));

export const readFile = (repoPath: string, path: string) =>
  invoke<string>("read_file", { repoPath, path });

// Resolves to true when the window is hidden and the app stays in the tray, to false when the app must exit.
export const hideToTray = () => invoke<boolean>("hide_to_tray");

// Shows, unminimizes and focuses the main window.
export const showWindow = () => invoke<void>("show_window");

// Opens in VS Code, never in the default handler: that could run a .py/.js file.
// Falls back to the file manager when VS Code is not found.
export async function openInEditor(repoRoot: string, path: string) {
  try {
    await invoke<void>("open_in_editor", { repoPath: repoRoot, path });
  } catch {
    const separator = repoRoot.includes("\\") ? "\\" : "/";
    await revealItemInDir(repoRoot + separator + path.split("/").join(separator));
  }
}
