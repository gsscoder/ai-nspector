import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type {
  AnalysisInfo,
  FlowsFile,
  ModuleRelation,
  ModulesFile,
  OverviewInfo,
  OverviewState,
  ProjectAnalysisProgress,
  ProjectReport,
  PromptStats,
  Repo,
  RepoEntry,
} from "@/types";

export const openRepo = (path: string) => invoke<Repo>("open_repo", { path });

export const listRepos = () => invoke<RepoEntry[]>("list_repos");

// A blank name restores the folder name.
export const updateRepo = ({ path, name, icon, color }: RepoEntry) =>
  invoke<void>("update_repo", { path, name, icon, color });

// Resolves to null when the user cancels the dialog.
export const pickFolder = () => open({ directory: true });

export const loadModules = (repoPath: string, projectId: string) =>
  invoke<ModulesFile | null>("load_modules", { repoPath, projectId });

export const generateModules = (repoPath: string, projectId: string) =>
  invoke<ModulesFile>("generate_modules", { repoPath, projectId });

export const loadFlows = (repoPath: string, projectId: string) =>
  invoke<FlowsFile | null>("load_flows", { repoPath, projectId });

export const generateFlows = (repoPath: string, projectId: string) =>
  invoke<FlowsFile>("generate_flows", { repoPath, projectId });

export const moduleRelations = (repoPath: string, projectId: string) =>
  invoke<ModuleRelation[]>("module_relations", { repoPath, projectId });

export const loadOverview = (repoPath: string) => invoke<OverviewState>("load_overview", { repoPath });

export const generateOverview = (repoPath: string, files: string[], infer: boolean) =>
  invoke<OverviewInfo>("generate_overview", { repoPath, files, infer });

export const cancelGeneration = () => invoke<void>("cancel_generation");

// Returns the unlisten function.
export const onModulesProgress = (cb: (stage: string) => void) =>
  listen<{ stage: string }>("modules-progress", (e) => cb(e.payload.stage));

export const listAnalyses = () => invoke<AnalysisInfo[]>("list_analyses");

export const startProjectAnalysis = (
  repoPath: string,
  projectId: string,
  analysisId: string,
  moduleIds: string[],
  files?: string[],
) => invoke<ProjectReport>("start_project_analysis", { repoPath, projectId, analysisId, moduleIds, files });

export const createProjectAgentPrompt = (repoPath: string, projectId: string, findings: { moduleId: string; text: string }[]) =>
  invoke<string>("create_project_agent_prompt", { repoPath, projectId, findings });

export const startFlowAnalysis = (repoPath: string, projectId: string, flowId: string) =>
  invoke<ProjectReport>("start_flow_analysis", { repoPath, projectId, flowId });

export const createFlowAgentPrompt = (repoPath: string, projectId: string, flowId: string, text: string) =>
  invoke<string>("create_flow_agent_prompt", { repoPath, projectId, flowId, text });

// Returns the unlisten function.
export const onChatDelta = (cb: (text: string) => void) =>
  listen<{ text: string }>("chat-delta", (e) => cb(e.payload.text));

// Returns the unlisten function.
export const onPromptStats = (cb: (stats: PromptStats) => void) =>
  listen<PromptStats>("prompt-stats", (e) => cb(e.payload));

// Returns the unlisten function.
export const onProjectAnalysisProgress = (cb: (progress: ProjectAnalysisProgress) => void) =>
  listen<ProjectAnalysisProgress>("project-analysis-progress", (e) => cb(e.payload));

export const readFile = (repoPath: string, path: string) =>
  invoke<string>("read_file", { repoPath, path });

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
