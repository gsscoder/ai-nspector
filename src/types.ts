// Shared TypeScript types mirroring the Rust structs in src-tauri/src/scan.rs.
export type Language = "python" | "dotnet" | "typescript" | "rust" | "go" | "other";

export type Role =
  | "backend"
  | "frontend"
  | "desktop"
  | "fullstack"
  | "library"
  | "cli"
  | "fixture"
  | "test"
  | "unknown";

// Paths are relative to the repo root and use forward slashes.
export interface Project {
  id: string;
  name: string;
  language: Language;
  // `language` first, then each other language with at least a fifth of the files.
  languages: Language[];
  role: Role;
  // Display names of the known frameworks in the manifest, sorted and unique.
  frameworks: string[];
  root: string;
  files: string[];
  // Sample or test data: listed, but it cannot be opened or analyzed.
  sample: boolean;
}

// Documentation file candidate for the repo overview; size in bytes. The backend sorts suggested files first, in priority order.
export interface DocFile {
  path: string;
  size: number;
  suggested: boolean;
}

// Mirror the types in src-tauri/src/agent_context.rs.
export type AgentGroup = "instructions" | "knowledge" | "agents" | "config";

export interface AgentFile {
  path: string;
  source: string; // the folder or file of the rule that matched
  group: AgentGroup;
  size: number;
  atStart: boolean; // an agent loads it at session start
  local: boolean; // git ignores it
  linkTarget?: string; // the repo path of the file that a link leads to; absent for a plain file
}

export interface Repo {
  root: string;
  name: string;
  projects: Project[];
  docs: DocFile[];
  // The files that direct AI coding agents, in display order.
  agentContext: AgentFile[];
  // The HEAD commit when the repo was scanned; null without git or without a commit.
  commit: string | null;
}

// Mirror the structs in src-tauri/src/git.rs. Paths are relative to the repo root, with forward slashes.
export type ChangeStatus = "modified" | "added" | "deleted" | "untracked" | "conflicted";

export interface ChangedFile {
  path: string;
  status: ChangeStatus;
  // Lines added and deleted; absent for an untracked or binary file.
  added?: number;
  deleted?: number;
}

export interface Changes {
  total: number; // can exceed files.length: the backend lists at most 1000 files
  files: ChangedFile[];
}

// branch: null on a detached HEAD. commit, committedAt: null before the first commit. committedAt: Unix seconds.
export interface RepoHead {
  branch: string | null;
  commit: string | null;
  committedAt: number | null;
}

// changes: null when the repo defines its own filter driver, so status must not run.
export interface GitState extends RepoHead {
  changes: Changes | null;
}

// The `repo-changed` event of the repo watch. Paths are repo-relative with `/` separators.
// all: events were lost, so every path is stale. git: the git state can differ (git folder or a tracked file that no view shows). structural: a file was created, removed or renamed, or an agent context path changed.
export interface RepoChanged {
  root: string;
  paths: string[];
  all: boolean;
  git: boolean;
  structural: boolean;
}

export interface Branches {
  local: string[];
  remote: string[]; // "origin/name"; none that has a local branch
}

export type BranchKind = "local" | "remote";

// Mirrors RepoEntry in src-tauri/src/settings.rs; absent fields are omitted.
export interface RepoEntry {
  path: string;
  name?: string;
  icon?: string;
  color?: string;
  category?: number;
  position?: number; // absent until the user drags a row
  missing: boolean;
}

// Mirrors Category in src-tauri/src/settings.rs.
export interface Category {
  id: number;
  name: string;
  collapsed: boolean;
  position?: number; // absent until the user drags a row
}

// Mirrors SidebarItem in src-tauri/src/settings.rs.
export type SidebarItem = { kind: "repo"; path: string } | { kind: "category"; id: number; repos: string[] };

export interface ReposView {
  repos: RepoEntry[];
  categories: Category[];
}

// Mirrors the structs in src-tauri/src/session.rs.
export type ProjectTab = "modules" | "graph" | "flows" | "reports";

export interface RepoLocation {
  path: string;
  projectId?: string;
  moduleId?: string;
  tab?: ProjectTab;
  file?: string;
  flow?: string;
  contextFile?: string; // set while the agent context screen is open
}

export interface SessionUi {
  openRepos: RepoLocation[];
  activeRepo?: string;
  settingsOpen: boolean;
  // collapsedAnalyses holds ids of analysis categories.
  rightSidebar: { open: boolean; pane: "analyses" | "tasks" | "overview" | "changes"; width?: number; collapsedAnalyses?: string[] };
  focusId?: string;
  tasks: PersistedTask[];
  diffSplit?: boolean;
  sidebarCollapsed?: boolean;
}

// A finished task of the Tasks pane; mirrors the struct in src-tauri/src/session.rs. Running tasks are never persisted.
export interface PersistedTask {
  id: number;
  title: string;
  repoRoot: string;
  repoName: string;
  key: string;
  projectId?: string;
  moduleId?: string;
  reportId?: string;
  kind?: "modules" | "findings";
  lastDurationSecs?: number;
  startedAt: number;
  stage: string;
  stats?: PromptStats;
  streamed: string;
  analysis?: ProjectAnalysisProgress;
  state:
    | { kind: "done"; durationSecs: number; summary: string }
    | { kind: "failed"; error: string }
    | { kind: "cancelled"; summary?: string };
  expanded?: boolean;
}

// Mirror the structs in src-tauri/src/store.rs.
export interface ModuleFile {
  path: string;
  primary: boolean;
}

export interface Module {
  id: string;
  name: string;
  purpose: string;
  files: ModuleFile[];
}

export interface ModulesFile {
  project: string;
  cacheKey: string;
  model: string;
  generatedAt: string;
  modules: Module[];
  outdated: boolean;
  durationSecs?: number;
  saveError?: string; // the file is not saved: it lives in the UI only
}

// from imports to: one module imports another; count is the number of file imports.
export interface ModuleRelation {
  from: string;
  to: string;
  count: number;
}

// Mirrors the struct in src-tauri/src/overview.rs. generatedAt is RFC 3339.
export interface OverviewInfo {
  generatedAt: string;
  files: string[];
  durationSecs?: number;
}

// Mirrors the enum in src-tauri/src/overview.rs. changed: the files were not written by this app or changed since.
export type OverviewState = { kind: "ready"; info: OverviewInfo } | { kind: "missing" } | { kind: "changed" };

// Mirror the structs in src-tauri/src/analysis.rs. createdAt is RFC 3339.
export interface AnalysisCategory {
  id: string;
  name: string;
}

export interface AnalysisInfo {
  id: string;
  name: string;
  category: AnalysisCategory;
  hint: string;
  description: string;
}

// One analyzed module of a report; a flow review has one entry with the flow in place of the module.
export interface ModuleReport {
  moduleId: string;
  moduleName: string;
  status: "done" | "nothingFound" | "failed";
  text: string;
  error: string | null;
  paths: string[];
}

// A saved analysis run. createdAt is RFC 3339; requested is the number of modules the run was asked to analyze.
export interface Report {
  id: string;
  projectId: string;
  kind: "modules" | "flow";
  analysis: string;
  model: string;
  createdAt: string;
  cancelled: boolean;
  durationSecs: number;
  requested: number;
  cacheKey: string;
  modules: ModuleReport[];
  agentPrompt: string | null;
  agentPromptEdited: boolean;
  outdated: boolean;
  saveError: string | null; // set when the report could not be saved
}

// reports are newest first; changed: ids of report files changed outside the app.
export interface ReportList {
  reports: Report[];
  changed: string[];
}

// Payload of the project-analysis-progress event; index is 1-based.
export interface ProjectAnalysisProgress {
  index: number;
  total: number;
  moduleName: string;
}

// Payload of the prompt-stats event: files and estimated tokens sent to the LLM.
export interface PromptStats {
  files: number;
  tokens: number;
}

// Mirror the structs in src-tauri/src/flows.rs. A flow is one LLM call in the code and everything that flows into it.
export type FlowPurpose = "classification" | "extraction" | "generation" | "rag_answer" | "agent_step" | "evaluation";
export type OutputContract = "free_text" | "structured";
export type InputTrust = "user_controlled" | "internal_only" | "unknown";
export type FlowDestination = "storage" | "ui" | "llm_call" | "execution" | "other";
export type PartKind = "system" | "user_template" | "tool_definition" | "output_schema" | "other";
export type ExternalType = "database" | "prompt_registry" | "env_config" | "feature_flag" | "other";

export interface FlowCapability {
  name: string;
  sideEffecting: boolean;
}

export interface FlowTags {
  purpose: FlowPurpose;
  // settings: scalars only, as written in the code
  model: { name: string | null; settings: Record<string, string | number | boolean | null> };
  outputContract: OutputContract;
  inputTrust: InputTrust;
  inputTrustNote?: string;
  capabilities: FlowCapability[];
  destination: FlowDestination[]; // empty when it could not be traced
}

// location is "path:line"; text is null only when external is set (content loaded at runtime).
// verified is false when text was not found verbatim (whitespace-normalized) in the source.
export interface FlowPart {
  kind: PartKind;
  label: string | null;
  text: string | null;
  location: string | null;
  external: { type: ExternalType; ref: string | null } | null;
  verified: boolean;
}

// locations are "path:line"; the first one is the interaction point. parts are in assembly order.
export interface Flow {
  id: string;
  name: string;
  summary: string;
  uncertain: boolean;
  locations: string[];
  tags: FlowTags;
  parts: FlowPart[];
}

// generatedAt is RFC 3339. candidates: files discovery found, sorted; unmatched: candidates in no flow location.
export interface FlowsFile {
  project: string;
  cacheKey: string;
  model: string;
  generatedAt: string;
  candidates: string[];
  unmatched: string[];
  flows: Flow[];
  outdated: boolean;
  durationSecs?: number;
  saveError?: string; // the file is not saved: it lives in the UI only
}

export interface FunctionMetric {
  name: string;
  line: number;
  value: number;
}

// longest and mostComplex are null for a file without named functions.
export interface Measure {
  codeLines: number;
  longest: FunctionMetric | null;
  mostComplex: FunctionMetric | null;
}

export type DependencyOrigin = "project" | "thirdParty" | "builtIn";

export interface Dependency {
  name: string;
  origin: DependencyOrigin;
}

export type Outlier = "size" | "longest" | "complexity";

// metrics and dependencies are null when the file was not parsed.
// usedBy is also null for C# and Go.
export interface FileMetrics {
  path: string;
  metrics: Measure | null;
  usedBy: string[] | null;
  dependencies: Dependency[] | null;
  outliers: Outlier[];
}
