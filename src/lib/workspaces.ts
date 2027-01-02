import { useCallback, useEffect, useMemo, useReducer, useRef, type Dispatch } from "react";
import { gitState, loadOverview, openRepo, rescanRepo } from "@/api";
import { contains } from "@/lib/changes";
import { EMPTY_FS, isStale, recordChange, type FsChanges } from "@/lib/fsChanges";
import { openableProjects } from "@/lib/project";
import type { FlowsFile, GitState, ModulesFile, OverviewState, ProjectTab, Repo, RepoChanged, RepoLocation } from "@/types";

export interface ModuleRef {
  projectId: string;
  moduleId: string;
}

// An unsaved result has no cache load that computes `outdated`, so it keeps the state of the repo at its arrival.
export type Arrived<T> = T & { arrivedAt?: { commit: string | null; revision: number } };

// The state of one open repo; it stays alive while the user looks at another repo, until Close repo.
export interface Workspace {
  repo: Repo;
  // undefined: not known yet or the load failed; null: not a git repo.
  git: GitState | null | undefined;
  // undefined: not known yet or the load failed.
  overviewState: OverviewState | undefined;
  overviewNoticeDismissed: boolean;
  projectId: string | null;
  moduleId: string | null;
  // By project id; a missing entry means not loaded, null means no modules yet. Not saved in the session.
  modules: Record<string, Arrived<ModulesFile> | null>;
  // As modules, for the LLM flows of a project.
  flowResults: Record<string, Arrived<FlowsFile> | null>;
  // Every project and module the user opened; their views stay mounted so their state survives a switch.
  visitedProjects: string[];
  visitedModules: ModuleRef[];
  // What each view shows; a missing entry means the view default. Keyed so a switch keeps the choice.
  tabs: Record<string, ProjectTab>; // by project id
  files: Record<string, string>; // by moduleKey
  flows: Record<string, string>; // by project id
  // The scope of the analyses. Not saved in the session.
  checkedModules: Record<string, Set<string>>; // by project id; a missing or empty entry means all
  checkedFiles: Record<string, Set<string>>; // by moduleKey; a missing entry means all
  // The changed file whose diff replaces the repo view; every navigation closes it. Not saved in the session.
  diffPath: string | null;
  // The file selected on the agent context screen; it can be gone, see contextFileIn. null while the screen is closed.
  // Every navigation closes it.
  contextPath: string | null;
  // The file changes of the repo on disk; views reload from it when they are visible. Not saved in the session.
  fs: FsChanges;
}

// A change of what a view shows inside one workspace.
export type UiChange =
  | { kind: "tab"; projectId: string; next: (current: ProjectTab) => ProjectTab }
  | { kind: "file"; projectId: string; moduleId: string; path: string }
  | { kind: "flow"; projectId: string; flowId: string }
  | { kind: "checkedModules"; projectId: string; moduleIds: Set<string> }
  | { kind: "checkedFiles"; projectId: string; moduleId: string; paths: Set<string> }
  | { kind: "diff"; path: string | null }
  | { kind: "context"; path: string }; // opens the agent context screen, or selects another file on it

// One screen of one open repo, as the navigation history keeps it.
export interface RepoPlace {
  kind: "repo";
  root: string;
  projectId: string | null;
  moduleId: string | null;
  contextPath: string | null;
  diffPath: string | null;
}

interface State {
  workspaces: Workspace[];
  activeRoot: string | null;
  // Session repos that did not open; they stay in the session so the user can locate them.
  unopened: RepoLocation[];
}

export const moduleKey = (projectId: string, moduleId: string) => `${projectId}\u0000${moduleId}`;

type Action =
  | { kind: "open"; repo: Repo }
  | { kind: "activate"; root: string }
  | { kind: "show"; place: RepoPlace | null } // null shows the start screen
  | { kind: "close"; root: string }
  | { kind: "restore"; workspaces: Workspace[]; unopened: RepoLocation[]; activeRoot: string | null }
  | { kind: "relocate"; oldPath: string; newPath: string }
  | { kind: "ui"; root: string; change: UiChange }
  | { kind: "overview"; root: string; state: OverviewState | undefined }
  | { kind: "fsChanged"; root: string; event: RepoChanged }
  | { kind: "git"; root: string; git: GitState | null | undefined }
  | { kind: "rescan"; root: string; repo: Repo }
  | { kind: "modules"; root: string; projectId: string; modules: ModulesFile | null }
  | { kind: "flowResult"; root: string; projectId: string; flows: FlowsFile | null }
  | { kind: "dismissNotice"; root: string };

const INITIAL: State = { workspaces: [], activeRoot: null, unopened: [] };

// The file that the agent context screen shows: the first one while the selected one is gone. The selection stays, as
// an editor can replace a file by a delete and a rename, and a scan can run between them.
export const contextFileIn = (repo: Repo, selected: string): string | null =>
  (repo.agentContext.find((f) => f.path === selected) ?? repo.agentContext[0])?.path ?? null;

// An event names only the target of a link, so the agent files that link to a changed path change with it.
function withLinks(event: RepoChanged, { agentContext }: Repo): RepoChanged {
  const links = agentContext.filter(({ linkTarget }) => linkTarget && event.paths.some((p) => contains(p, linkTarget)));
  return { ...event, paths: [...event.paths, ...links.map((f) => f.path)] };
}

// With a saved location, ids that no longer exist in the repo fall back to the repo screen.
function newWorkspace(repo: Repo, location?: RepoLocation): Workspace {
  const projects = openableProjects(repo.projects);
  const only = projects.length === 1 ? projects[0].id : null;
  const projectId =
    location === undefined ? only : (projects.find((p) => p.id === location.projectId)?.id ?? null);
  const moduleId = projectId === null ? null : (location?.moduleId ?? null);
  const empty: Workspace = {
    repo,
    git: undefined,
    overviewState: undefined,
    overviewNoticeDismissed: false,
    projectId: null,
    moduleId: null,
    modules: {},
    flowResults: {},
    visitedProjects: [],
    visitedModules: [],
    tabs: {},
    files: {},
    flows: {},
    checkedModules: {},
    checkedFiles: {},
    diffPath: null,
    contextPath: null,
    fs: EMPTY_FS,
  };
  if (location?.contextFile !== undefined) return withContext(empty, location.contextFile);
  const placed = withLocation(empty, projectId, moduleId);
  if (projectId === null || location === undefined) return placed;
  return {
    ...placed,
    tabs: location.tab === undefined ? {} : { [projectId]: location.tab },
    files: moduleId === null || location.file === undefined ? {} : { [moduleKey(projectId, moduleId)]: location.file },
    flows: location.flow === undefined ? {} : { [projectId]: location.flow },
  };
}

function toLocation(w: Workspace): RepoLocation {
  const { projectId, moduleId } = w;
  return {
    path: w.repo.root,
    projectId: projectId ?? undefined,
    moduleId: moduleId ?? undefined,
    tab: projectId === null ? undefined : w.tabs[projectId],
    file: projectId === null || moduleId === null ? undefined : w.files[moduleKey(projectId, moduleId)],
    flow: projectId === null ? undefined : w.flows[projectId],
    contextFile: w.contextPath ?? undefined,
  };
}

function applyUiChange(w: Workspace, change: UiChange): Workspace {
  switch (change.kind) {
    case "tab":
      return { ...w, tabs: { ...w.tabs, [change.projectId]: change.next(w.tabs[change.projectId] ?? "modules") } };
    case "file":
      return { ...w, files: { ...w.files, [moduleKey(change.projectId, change.moduleId)]: change.path } };
    case "flow":
      return { ...w, flows: { ...w.flows, [change.projectId]: change.flowId } };
    case "checkedModules":
      return { ...w, checkedModules: { ...w.checkedModules, [change.projectId]: change.moduleIds } };
    case "checkedFiles":
      return { ...w, checkedFiles: { ...w.checkedFiles, [moduleKey(change.projectId, change.moduleId)]: change.paths } };
    case "diff":
      return { ...w, diffPath: change.path };
    case "context":
      return withContext(w, change.path);
  }
}

// Only a hint: when the load fails, the dialog still works and generation reports its own errors.
function loadOverviewHint(dispatch: Dispatch<Action>, root: string) {
  loadOverview(root).then(
    (state) => dispatch({ kind: "overview", root, state }),
    () => dispatch({ kind: "overview", root, state: undefined }),
  );
}

function withLocation(w: Workspace, projectId: string | null, moduleId: string | null): Workspace {
  const visitedProjects =
    projectId === null || w.visitedProjects.includes(projectId) ? w.visitedProjects : [...w.visitedProjects, projectId];
  const seen = (m: ModuleRef) => m.projectId === projectId && m.moduleId === moduleId;
  const visitedModules =
    projectId === null || moduleId === null || w.visitedModules.some(seen)
      ? w.visitedModules
      : [...w.visitedModules, { projectId, moduleId }];
  return { ...w, projectId, moduleId, visitedProjects, visitedModules, diffPath: null, contextPath: null };
}

const withContext = (w: Workspace, path: string): Workspace => ({
  ...withLocation(w, null, null),
  contextPath: w.repo.agentContext.length === 0 ? null : path,
});

function arrived<T extends { saveError?: string }>({ repo, fs }: Workspace, result: T | null): Arrived<T> | null {
  if (result?.saveError === undefined) return result;
  return { ...result, arrivedAt: { commit: repo.commit, revision: fs.revision } };
}

// A change of the commit or of a file under the project root makes an unsaved result outdated.
export function isOutdated(
  { outdated, arrivedAt }: Arrived<{ outdated: boolean }>,
  commit: string | null,
  fs: FsChanges,
  projectRoot: string,
): boolean {
  if (arrivedAt === undefined) return outdated;
  return arrivedAt.commit !== commit || isStale(fs, arrivedAt.revision, projectRoot);
}

// New modules make the checks of the old ones meaningless.
function withModules(w: Workspace, projectId: string, modules: ModulesFile | null): Workspace {
  const next = { ...w, modules: { ...w.modules, [projectId]: arrived(w, modules) } };
  if (w.modules[projectId]?.generatedAt === modules?.generatedAt) return next;
  const { [projectId]: _, ...checkedModules } = w.checkedModules;
  const prefix = moduleKey(projectId, "");
  const checkedFiles = Object.fromEntries(Object.entries(w.checkedFiles).filter(([key]) => !key.startsWith(prefix)));
  return { ...next, checkedModules, checkedFiles };
}

function withPlace(w: Workspace, { projectId, moduleId, contextPath, diffPath }: RepoPlace): Workspace {
  const located = contextPath === null ? withLocation(w, projectId, moduleId) : withContext(w, contextPath);
  return { ...located, diffPath };
}

const update = (state: State, root: string, change: (w: Workspace) => Workspace): State => ({
  ...state,
  workspaces: state.workspaces.map((w) => (w.repo.root === root ? change(w) : w)),
});

function reduce(state: State, action: Action): State {
  switch (action.kind) {
    case "open": {
      const root = action.repo.root;
      const saved = state.unopened.find((l) => l.path === root);
      return {
        workspaces: state.workspaces.some((w) => w.repo.root === root)
          ? state.workspaces
          : [...state.workspaces, newWorkspace(action.repo, saved)],
        activeRoot: root,
        unopened: state.unopened.filter((l) => l.path !== root),
      };
    }
    case "activate":
      return state.workspaces.some((w) => w.repo.root === action.root) ? { ...state, activeRoot: action.root } : state;
    case "show": {
      const { place } = action;
      if (place === null) return { ...state, activeRoot: null };
      if (!state.workspaces.some((w) => w.repo.root === place.root)) return state;
      return { ...update(state, place.root, (w) => withPlace(w, place)), activeRoot: place.root };
    }
    case "close":
      return {
        workspaces: state.workspaces.filter((w) => w.repo.root !== action.root),
        activeRoot: state.activeRoot === action.root ? null : state.activeRoot,
        unopened: state.unopened.filter((l) => l.path !== action.root),
      };
    // A repo that the user opened during the load stays, and stays active.
    case "restore": {
      const open = new Set(state.workspaces.map((w) => w.repo.root));
      return {
        workspaces: [...action.workspaces.filter((w) => !open.has(w.repo.root)), ...state.workspaces],
        activeRoot: state.activeRoot ?? action.activeRoot,
        unopened: action.unopened.filter((l) => !open.has(l.path)),
      };
    }
    case "relocate": {
      const opened = state.workspaces.find((w) => w.repo.root === action.oldPath);
      const known = opened ? toLocation(opened) : state.unopened.find((l) => l.path === action.oldPath);
      if (!known) return state;
      return {
        workspaces: state.workspaces.filter((w) => w !== opened),
        activeRoot: state.activeRoot === action.oldPath ? null : state.activeRoot,
        unopened: [...state.unopened.filter((l) => l.path !== action.oldPath), { ...known, path: action.newPath }],
      };
    }
    case "ui":
      return update(state, action.root, (w) => applyUiChange(w, action.change));
    case "overview":
      return update(state, action.root, (w) => ({ ...w, overviewState: action.state }));
    case "fsChanged":
      return update(state, action.root, (w) => ({ ...w, fs: recordChange(w.fs, withLinks(action.event, w.repo)) }));
    case "git":
      return update(state, action.root, (w) => ({ ...w, git: action.git }));
    // The repo changed on disk: a project that is gone falls back to the repo screen, and so does the agent context
    // screen without agent files; everything else stays.
    case "rescan":
      return update(state, action.root, (w) => {
        const contextPath = action.repo.agentContext.length === 0 ? null : w.contextPath;
        const scanned = { ...w, repo: action.repo, contextPath };
        const kept = openableProjects(action.repo.projects).some((p) => p.id === w.projectId);
        return w.projectId === null || kept ? scanned : withLocation(scanned, null, null);
      });
    case "modules":
      return update(state, action.root, (w) => withModules(w, action.projectId, action.modules));
    case "flowResult":
      return update(state, action.root, (w) => ({
        ...w,
        flowResults: { ...w.flowResults, [action.projectId]: arrived(w, action.flows) },
      }));
    case "dismissNotice":
      return update(state, action.root, (w) => ({ ...w, overviewNoticeDismissed: true }));
  }
}

export function useWorkspaces() {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  // The number of the newest git request per root; an older answer is dropped.
  const gitRequests = useRef(new Map<string, number>());
  // The running scan per root. A request during it sets again: one more scan then covers all of them.
  const scans = useRef(new Map<string, { again: boolean; done: Promise<void> }>());
  // A failed load leaves git undefined and a failed rescan leaves the old repo; the next refresh tries again.
  const rescan = useCallback((root: string): Promise<void> => {
    const running = scans.current.get(root);
    if (running !== undefined) {
      running.again = true;
      return running.done;
    }
    const scan = { again: false, done: Promise.resolve() };
    scans.current.set(root, scan);
    const run = async () => {
      do {
        scan.again = false;
        try {
          dispatch({ kind: "rescan", root, repo: await rescanRepo(root) });
        } catch (e) {
          console.error(e);
        }
        // another pass would register a closed repo again
      } while (scan.again && stateRef.current.workspaces.some((w) => w.repo.root === root));
      scans.current.delete(root);
    };
    scan.done = run();
    return scan.done;
  }, []);
  const refreshGit = useCallback(async (root: string) => {
    const request = (gitRequests.current.get(root) ?? 0) + 1;
    gitRequests.current.set(root, request);
    const git = await gitState(root).catch(() => undefined);
    if (gitRequests.current.get(root) !== request) return;
    dispatch({ kind: "git", root, git });
    const scanned = stateRef.current.workspaces.find((w) => w.repo.root === root)?.repo.commit;
    if (git === undefined || scanned === undefined || (git?.commit ?? null) === scanned) return;
    await rescan(root);
  }, [rescan]);
  const actions = useMemo(
    () => ({
      open: (repo: Repo) => {
        dispatch({ kind: "open", repo });
        loadOverviewHint(dispatch, repo.root);
        void refreshGit(repo.root);
      },
      // Opens every saved repo; one that fails stays in the session without a workspace.
      restore: async (locations: RepoLocation[], activeRepo: string | undefined) => {
        const results = await Promise.allSettled(locations.map((l) => openRepo(l.path)));
        const opened: Workspace[] = [];
        const unopened: RepoLocation[] = [];
        results.forEach((result, i) => {
          if (result.status === "fulfilled") opened.push(newWorkspace(result.value, locations[i]));
          else unopened.push(locations[i]);
        });
        const activeRoot = opened.find((w) => w.repo.root === activeRepo)?.repo.root ?? null;
        dispatch({ kind: "restore", workspaces: opened, unopened, activeRoot });
        opened.forEach((w) => {
          loadOverviewHint(dispatch, w.repo.root);
          void refreshGit(w.repo.root);
        });
      },
      refreshGit,
      refreshAllGit: () => stateRef.current.workspaces.forEach((w) => void refreshGit(w.repo.root)),
      fsChanged: (event: RepoChanged) => dispatch({ kind: "fsChanged", root: event.root, event }),
      // Whether the event names a listed agent file or its link target; the backend cannot mark a doc that only an instruction file names.
      changesAgentFile: (event: RepoChanged) =>
        stateRef.current.workspaces
          .find((w) => w.repo.root === event.root)
          ?.repo.agentContext.some((f) => event.paths.some((p) => p === f.path || p === f.linkTarget)) ?? false,
      rescan,
      // The old workspace closes; the caller opens the repo at its new path.
      relocate: (oldPath: string, newPath: string) => dispatch({ kind: "relocate", oldPath, newPath }),
      change: (root: string, change: UiChange) => dispatch({ kind: "ui", root, change }),
      activate: (root: string) => dispatch({ kind: "activate", root }),
      // Without a project the repo screen shows; without a module the project shows.
      navigate: (root: string, projectId: string | null = null, moduleId: string | null = null) =>
        dispatch({ kind: "show", place: { kind: "repo", root, projectId, moduleId, contextPath: null, diffPath: null } }),
      show: (place: RepoPlace | null) => dispatch({ kind: "show", place }),
      close: (root: string) => dispatch({ kind: "close", root }),
      setOverviewState: (root: string, overviewState: OverviewState | undefined) =>
        dispatch({ kind: "overview", root, state: overviewState }),
      setModules: (root: string, projectId: string, modules: ModulesFile | null) =>
        dispatch({ kind: "modules", root, projectId, modules }),
      setFlowResult: (root: string, projectId: string, flows: FlowsFile | null) =>
        dispatch({ kind: "flowResult", root, projectId, flows }),
      dismissOverviewNotice: (root: string) => dispatch({ kind: "dismissNotice", root }),
    }),
    [refreshGit, rescan],
  );
  const isOpen = useCallback((root: string) => state.workspaces.some((w) => w.repo.root === root), [state.workspaces]);
  // undefined: the repo is not open, or its git is not known yet.
  const gitOf = useCallback(
    (root: string) => state.workspaces.find((w) => w.repo.root === root)?.git,
    [state.workspaces],
  );
  const active = state.workspaces.find((w) => w.repo.root === state.activeRoot);
  const locations = useMemo(
    () => [...state.workspaces.map(toLocation), ...state.unopened],
    [state.workspaces, state.unopened],
  );
  return { workspaces: state.workspaces, active, activeRoot: state.activeRoot, locations, isOpen, gitOf, ...actions };
}
