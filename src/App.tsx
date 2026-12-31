import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowLeft, ArrowRight, CircleQuestionMark, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Settings as SettingsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import AboutDialog from "@/components/AboutDialog";
import AnalysesPanel from "@/components/AnalysesPanel";
import ChangeScreen from "@/components/ChangeScreen";
import ChangesPanel from "@/components/ChangesPanel";
import ConfirmDialog from "@/components/ConfirmDialog";
import LeftSidebar from "@/components/LeftSidebar";
import Notice from "@/components/Notice";
import OverviewDialog from "@/components/OverviewDialog";
import OverviewPanel from "@/components/OverviewPanel";
import RepoSidebar from "@/components/RepoSidebar";
import RepoView from "@/components/RepoView";
import RightSidebar, {
  clampWidth as clampRightWidth,
  DEFAULT_RIGHT_WIDTH,
  MarkedIcon,
  type RightPane,
} from "@/components/RightSidebar";
import Settings from "@/components/Settings";
import TasksPanel from "@/components/TasksPanel";
import TitlePath from "@/components/TitlePath";
import Toasts from "@/components/Toasts";
import WindowControls from "@/components/WindowControls";
import { AnalysesPaneContext, AnalysisCatalogContext, useLoadedAnalysisCatalog } from "@/lib/analyses";
import { forgetAnalysisRuns } from "@/lib/analysisRun";
import { ALL_CONFIRMATIONS, ConfirmationsContext } from "@/lib/confirmations";
import { DiffContext } from "@/lib/diffContext";
import { CoveredContext } from "@/lib/fsChanges";
import { cn } from "@/lib/utils";
import { useFontZoom } from "@/lib/fontZoom";
import { isComplete, LlmConfiguredContext } from "@/lib/llmConfigured";
import { strongestMark, useSidebarMarks } from "@/lib/marks";
import {
  closeRepoOperations,
  isOperationRunning,
  markTasksSeen,
  relocateRepoOperations,
  restoreOperations,
  startOperationListeners,
  usePersistedTasks,
  type Task,
} from "@/lib/operations";
import { flushPrompts, forgetReports, isAgentPromptKey, requestReport } from "@/lib/reports";
import { useNavigation, type Place } from "@/lib/navigation";
import { restoreFocus, TRANSIENT_FOCUS, useFocusId, useSessionSave } from "@/lib/session";
import { useWorkspaces } from "@/lib/workspaces";
import { hideToTray, onRepoChanged, openRepo, showWindow, switchBranch, unwatchRepo, watchRepo } from "@/api";
import { getSettings, loadSession, saveConfirmation, type ConfirmationId } from "@/settingsApi";
import type { BranchKind, OverviewInfo, RepoChanged, RepoEntry, SessionUi } from "@/types";

function App() {
  useFontZoom();
  const [showSettings, setShowSettings] = useState(false);
  const [diffSplit, setDiffSplit] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const workspaces = useWorkspaces();
  const analysisCatalog = useLoadedAnalysisCatalog();
  // undefined: not known yet or the load failed.
  const [llmConfigured, setLlmConfigured] = useState<boolean | undefined>(undefined);
  const [confirmations, setConfirmations] = useState(ALL_CONFIRMATIONS); // the safe choice until the settings are loaded
  const [confirmationError, setConfirmationError] = useState<string | null>(null);
  const [llmNoticeDismissed, setLlmNoticeDismissed] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [closeBlocked, setCloseBlocked] = useState(false); // a prompt edit could not be saved
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [watchError, setWatchError] = useState<string | null>(null);
  const [rightSidebar, setRightSidebar] = useState<{ open: boolean; pane: RightPane; width: number; collapsedAnalyses?: string[] }>({
    open: true,
    pane: "analyses",
    width: DEFAULT_RIGHT_WIDTH,
  });
  // The session is saved only after it loaded, so the empty start state never overwrites it.
  const [sessionState, setSessionState] = useState<"loading" | "restored" | "failed">("loading");
  const [focusId, setFocusId] = useFocusId();
  const persistedTasks = usePersistedTasks();
  const { active, activeRoot, change, navigate, show, restore, refreshGit, fsChanged, changesAgentFile, rescan } = workspaces;
  const repo = active?.repo;
  const diffPath = active?.diffPath ?? null;
  const diffOpen = diffPath !== null && !showSettings;
  const repoViewCovered = showSettings || diffOpen;
  const overviewState = active?.overviewState;
  const showOverviewNotice = active !== undefined && !active.overviewNoticeDismissed;
  // undefined: not known yet or the load failed; null: the repo has no usable overview.
  const overview: OverviewInfo | null | undefined =
    overviewState === undefined ? undefined : overviewState.kind === "ready" ? overviewState.info : null;

  useEffect(() => startOperationListeners(), []);

  // The control that opened the diff of path; a history step can show the diff of another file.
  const diffOpener = useRef<{ path: string; focusId: string } | null>(null);
  const openDiff = useCallback(
    (path: string, returnFocusId?: string) => {
      if (activeRoot === null) return;
      diffOpener.current = returnFocusId === undefined ? null : { path, focusId: returnFocusId };
      change(activeRoot, { kind: "diff", path });
      setShowSettings(false);
      setRightSidebar((current) => ({ ...current, open: true, pane: "changes" }));
    },
    [activeRoot, change],
  );
  const diffContext = useMemo(
    () => ({ split: diffSplit, setSplit: setDiffSplit, openDiff }),
    [diffSplit, openDiff],
  );

  const visiblePane = rightSidebar.open ? rightSidebar.pane : undefined;
  const marks = useSidebarMarks(workspaces.workspaces, workspaces.activeRoot, visiblePane);
  // the toggle stands for the tabs only while the sidebar is hidden
  const toggleMark = rightSidebar.open ? undefined : strongestMark(marks);
  const toggleLabel = toggleMark && `Sidebar, ${toggleMark.label}`;
  const analysesShown = visiblePane === "analyses";
  const analysesPane = useMemo(
    () => ({
      shown: analysesShown,
      show: () => {
        setRightSidebar((current) => ({ ...current, open: true, pane: "analyses" }));
        // the button that opens the pane unmounts; focus the tab after the render
        requestAnimationFrame(() => restoreFocus("pane:analyses"));
      },
    }),
    [analysesShown],
  );

  // A close hides the window to the tray. Without a tray, or on Exit from its menu, the app exits, unless an edit
  // cannot be saved; the dialog then exits on request.
  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      const hidden = await hideToTray().catch((e: unknown) => {
        console.error(e);
        return false;
      });
      if (hidden) {
        event.preventDefault();
        return;
      }
      if (await flushPrompts()) return;
      event.preventDefault();
      // Exit from the tray menu can come while the window is hidden
      showWindow().catch((e: unknown) => console.error(e));
      setCloseBlocked(true);
    });
    return () => {
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, []);

  // The branch and the changes can change outside the app: read them again on activation and on window focus.
  useEffect(() => {
    if (activeRoot === null) return;
    void refreshGit(activeRoot);
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) void refreshGit(activeRoot);
    });
    return () => {
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [activeRoot, refreshGit]);

  // Only the active repo is watched. A file change refreshes git and the views; it never starts an LLM call.
  useEffect(() => {
    setWatchError(null);
    if (activeRoot === null) {
      unwatchRepo().catch((e: unknown) => console.error(e));
      return;
    }
    let stale = false;
    const apply = (event: RepoChanged) => {
      fsChanged(event);
      void refreshGit(activeRoot);
      // A new commit already rescans in refreshGit; created, removed and renamed files and agent files need it without one.
      if (event.structural || event.all || changesAgentFile(event)) void rescan(activeRoot);
    };
    const unlisten = onRepoChanged((event) => {
      if (event.root === activeRoot) apply(event);
    });
    watchRepo(activeRoot)
      .catch((e: unknown) => {
        if (!stale) setWatchError(`Cannot watch the repo, so changes on disk do not show by themselves. ${String(e)}`);
      })
      .then(() => unlisten)
      // Changes made before the watch and the listener were ready sent no event.
      .then(() => {
        if (!stale) apply({ root: activeRoot, paths: [], all: true, git: true, structural: true });
      })
      .catch((e: unknown) => console.error(e));
    return () => {
      stale = true;
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [activeRoot, refreshGit, fsChanged, changesAgentFile, rescan]);

  useEffect(() => {
    let cancelled = false;
    loadSession()
      .then(async (session) => {
        await restore(session.openRepos, session.activeRepo);
        if (cancelled) return;
        setShowSettings(session.settingsOpen);
        setDiffSplit(session.diffSplit ?? false);
        setSidebarCollapsed(session.sidebarCollapsed ?? false);
        setRightSidebar({
          open: session.rightSidebar.open,
          pane: session.rightSidebar.pane,
          width: clampRightWidth(session.rightSidebar.width ?? DEFAULT_RIGHT_WIDTH),
          collapsedAnalyses: session.rightSidebar.collapsedAnalyses,
        });
        setFocusId(session.focusId);
        restoreOperations(session.tasks);
        setSessionState("restored");
        if (session.focusId !== undefined) restoreFocus(session.focusId);
      })
      .catch((e: unknown) => {
        console.error(e);
        if (!cancelled) setSessionState("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [restore, setFocusId]);

  const session = useMemo<SessionUi>(
    () => ({
      openRepos: workspaces.locations,
      activeRepo: workspaces.activeRoot ?? undefined,
      settingsOpen: showSettings,
      rightSidebar,
      diffSplit: diffSplit || undefined,
      sidebarCollapsed: sidebarCollapsed || undefined,
      focusId,
      tasks: persistedTasks,
    }),
    [workspaces.locations, workspaces.activeRoot, showSettings, diffSplit, sidebarCollapsed, rightSidebar, focusId, persistedTasks],
  );
  useSessionSave(session, sessionState === "restored");

  const place = useMemo<Place>(() => {
    if (showSettings) return { kind: "settings" };
    if (active === undefined) return { kind: "start" };
    const { repo, projectId, moduleId, contextPath, diffPath } = active;
    return { kind: "repo", root: repo.root, projectId, moduleId, contextPath, diffPath };
  }, [showSettings, active]);
  const goTo = useCallback(
    (target: Place) => {
      if (target.kind !== "settings") show(target.kind === "repo" ? target : null);
      setShowSettings(target.kind === "settings");
    },
    [show],
  );
  const { back, forward } = useNavigation({
    place,
    workspaces: workspaces.workspaces,
    enabled: sessionState !== "loading",
    goTo,
  });

  function navigateTo(root: string, projectId?: string, moduleId?: string) {
    navigate(root, projectId, moduleId);
    setShowSettings(false);
  }

  function openContext(path: string) {
    if (activeRoot === null) return;
    change(activeRoot, { kind: "context", path });
    setShowSettings(false);
  }

  function openTask(task: Task) {
    markTasksSeen((t) => t.id === task.id);
    navigateTo(task.repoRoot, task.projectId, task.moduleId);
    if (task.projectId !== undefined && task.reportId !== undefined) {
      const tab = isAgentPromptKey(task.key) ? "prompt" : "findings";
      requestReport(task.repoRoot, task.projectId, { reportId: task.reportId, moduleId: task.moduleId, tab });
    } else if (task.state.kind !== "waiting") task.onOpen?.();
    // while the overview run is active, the dialog would only show a disabled Generate
    else if (!isOperationRunning(`overview:${task.repoRoot}`)) task.onCreateOverview?.();
  }

  // The state is read again after a failed switch too: git may have changed the worktree before it refused.
  async function switchTo(kind: BranchKind, name: string) {
    if (repo === undefined) return;
    const root = repo.root;
    setSwitching(true);
    setSwitchError(null);
    try {
      await switchBranch(root, kind, name);
    } catch (e) {
      setSwitchError(`Could not switch to ${name}. ${String(e)}`);
    }
    await refreshGit(root);
    setSwitching(false);
  }

  function closeDiff() {
    if (activeRoot === null || diffPath === null) return;
    change(activeRoot, { kind: "diff", path: null });
    const opener = diffOpener.current;
    restoreFocus(opener?.path === diffPath ? opener.focusId : `change:${diffPath}`);
  }

  function activateRepo(root: string) {
    workspaces.activate(root);
    setShowSettings(false);
  }

  function closeRepo(root: string) {
    closeRepoOperations(root);
    forgetReports(root);
    forgetAnalysisRuns(root);
    workspaces.close(root);
  }

  // The repo now lives at the entry's path: the old workspace goes, then the repo opens there as any other.
  function relocated(oldPath: string, entry: RepoEntry) {
    relocateRepoOperations(oldPath, entry.path);
    forgetReports(oldPath);
    forgetAnalysisRuns(oldPath);
    workspaces.relocate(oldPath, entry.path);
    setFocusId((current) => (current === `repo:${oldPath}` ? `repo:${entry.path}` : current));
    openRepo(entry.path).then(
      (opened) => {
        workspaces.open(opened);
        setShowSettings(false);
      },
      (e: unknown) => console.error(e),
    );
  }

  const setConfirmation = useCallback((id: ConfirmationId, ask: boolean) => {
    setConfirmationError(null);
    saveConfirmation(id, ask).then(
      () => setConfirmations((current) => ({ ...current, [id]: ask })),
      (e: unknown) => setConfirmationError(`The confirmation choice was not saved. ${String(e)}`),
    );
  }, []);
  const confirmationChoices = useMemo(() => ({ confirmations, setConfirmation }), [confirmations, setConfirmation]);

  const refreshFromSettings = useCallback(() => {
    getSettings()
      .then(({ roles, configs, confirmations }) => {
        setConfirmations(confirmations);
        const configured = isComplete(configs.find((c) => c.id === roles.core));
        setLlmConfigured(configured);
        if (configured) setLlmNoticeDismissed(false);
      })
      .catch(() => setLlmConfigured(undefined));
  }, []);

  useEffect(() => {
    if (!showSettings) refreshFromSettings();
  }, [showSettings, refreshFromSettings]);

  const historyControls = (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label="Back"
        title="Back (Alt+Left)"
        disabled={back === undefined}
        onClick={back}
      >
        <ArrowLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label="Forward"
        title="Forward (Alt+Right)"
        disabled={forward === undefined}
        onClick={forward}
      >
        <ArrowRight />
      </Button>
    </>
  );

  const toggleSidebar = () => setSidebarCollapsed((collapsed) => !collapsed);
  const toggleRightSidebar = () => setRightSidebar((current) => ({ ...current, open: !current.open }));
  const showOverviewPane = () => setRightSidebar((current) => ({ ...current, open: true, pane: "overview" }));
  const overviewAction = { label: "Show the Overview pane", run: showOverviewPane };
  const onSidebarShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    if (key !== "b" && key !== "l") return;
    // an open dialog or menu belongs to the current screen
    if (document.querySelector(TRANSIENT_FOCUS) !== null) return;
    e.preventDefault();
    const focusId = key === "b" ? "title:left-sidebar" : "title:sidebar";
    const onButton = document.activeElement?.getAttribute("data-focus-id") === focusId;
    if (key === "b") toggleSidebar();
    else toggleRightSidebar();
    if (onButton) requestAnimationFrame(() => restoreFocus(focusId));
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => onSidebarShortcut(e);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const sidebarToggle = (
    <Button
      variant="ghost"
      size="icon-sm"
      className="text-muted-foreground"
      aria-label="Left sidebar"
      title="Toggle sidebar (Ctrl+B)"
      data-focus-id="title:left-sidebar"
      onClick={() => {
        toggleSidebar();
        // the button remounts in the other parent; focus the new one after the render
        requestAnimationFrame(() => restoreFocus("title:left-sidebar"));
      }}
    >
      {sidebarCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
    </Button>
  );

  const sidebarFooter = (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label="About"
        title="About"
        data-focus-id="sidebar:about"
        onClick={() => setShowAbout(true)}
      >
        <CircleQuestionMark />
      </Button>
      <Button
        variant={showSettings ? "secondary" : "ghost"}
        size="icon-sm"
        className={showSettings ? undefined : "text-muted-foreground"}
        aria-label="Settings"
        aria-pressed={showSettings}
        title="Settings"
        data-focus-id="sidebar:settings"
        onClick={() => setShowSettings(!showSettings)}
      >
        <SettingsIcon />
      </Button>
    </>
  );

  const titleActions = (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="mr-2 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground"
        aria-label={toggleLabel ?? "Sidebar"}
        aria-pressed={rightSidebar.open}
        data-focus-id="title:sidebar"
        title={toggleLabel ?? "Toggle right sidebar (Ctrl+L)"}
        onClick={() => {
          toggleRightSidebar();
          // the button remounts in the other parent; focus the new one after the render
          requestAnimationFrame(() => restoreFocus("title:sidebar"));
        }}
      >
        <MarkedIcon Icon={rightSidebar.open ? PanelRightClose : PanelRightOpen} mark={toggleMark} />
      </Button>
      <WindowControls />
    </>
  );

  return (
    <ConfirmationsContext.Provider value={confirmationChoices}>
      <div className="flex h-screen bg-background text-foreground">
        <LeftSidebar
          open={!sidebarCollapsed}
          onToggle={toggleSidebar}
          titleControls={
            <>
              {sidebarToggle}
              {/* No drag region: a click on a disabled button lands here and must not move the window. */}
              <div className="ml-auto flex">{historyControls}</div>
            </>
          }
          footer={sidebarFooter}
        >
          <RepoSidebar
            activeRoot={repo?.root}
            isOpen={workspaces.isOpen}
            onOpen={(r) => {
              workspaces.open(r);
              setShowSettings(false);
            }}
            onActivate={activateRepo}
            onFocusActive={() => repo && navigateTo(repo.root)}
            onClose={closeRepo}
            onRelocated={relocated}
          />
        </LeftSidebar>
        <div className="flex min-w-0 flex-1 flex-col">
          <header
            data-tauri-drag-region
            className="flex h-9 shrink-0 select-none items-center border-b bg-card/40"
          >
            {sidebarCollapsed && (
              // No drag region, as in the sidebar strip.
              <div className="flex">
                {sidebarToggle}
                {historyControls}
              </div>
            )}
            {showSettings ? (
              <Button
                variant="secondary"
                size="sm"
                className="ml-1.5 rounded-full"
                data-focus-id="title:back"
                onClick={() => {
                  setShowSettings(false);
                  restoreFocus("sidebar:settings"); // this button unmounts
                }}
              >
                <ArrowLeft data-icon="inline-start" />
                Back to app
              </Button>
            ) : (
              <TitlePath
                workspace={active}
                openRepos={workspaces.workspaces}
                covered={diffOpen}
                onNavigate={(projectId, moduleId) => repo && navigateTo(repo.root, projectId, moduleId)}
                onOpenContext={openContext}
                onActivate={activateRepo}
                onCloseRepo={closeRepo}
              />
            )}
            <div data-tauri-drag-region className="min-w-30 flex-1 self-stretch" />
            {!rightSidebar.open && titleActions}
          </header>
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            {switchError !== null && (
              <Notice tone="error" onDismiss={() => setSwitchError(null)}>
                {switchError}
              </Notice>
            )}
            {watchError !== null && (
              <Notice tone="error" onDismiss={() => setWatchError(null)}>
                {watchError}
              </Notice>
            )}
            {confirmationError !== null && (
              <Notice tone="error" onDismiss={() => setConfirmationError(null)}>
                {confirmationError}
              </Notice>
            )}
            {!showSettings && repo !== undefined && (
              <>
                {llmConfigured === false && !llmNoticeDismissed && (
                  <Notice tone="error" onDismiss={() => setLlmNoticeDismissed(true)}>
                    The LLM is not configured. Core features need the AI and do not work until you select a complete
                    configuration as the Core model in Settings.
                  </Notice>
                )}
                {overviewState?.kind === "missing" && showOverviewNotice && (
                  <Notice tone="warning" action={overviewAction} onDismiss={() => workspaces.dismissOverviewNotice(repo.root)}>
                    This repo has no overview. AI tasks wait for it. Use Create overview to create it.
                  </Notice>
                )}
                {overviewState?.kind === "changed" && showOverviewNotice && (
                  <Notice tone="error" action={overviewAction} onDismiss={() => workspaces.dismissOverviewNotice(repo.root)}>
                    The overview files of this repo are unverified or changed since this app wrote them. They could be edited,
                    or the repo could be moved or cloned. The app does not send them to the AI. Review them, or use Create
                    overview to write them again.
                  </Notice>
                )}
              </>
            )}
            <main inert={switching} className={`flex flex-1 flex-col overflow-auto ${repo || showSettings ? "p-6" : "p-4"}`}>
              <DiffContext.Provider value={diffContext}>
                <div className={cn("min-h-0 w-full flex-1", !diffOpen && "mx-auto max-w-7xl")}>
                  <div className={repoViewCovered ? "hidden" : "h-full"}>
                    <AnalysisCatalogContext.Provider value={analysisCatalog}>
                      <LlmConfiguredContext.Provider value={llmConfigured}>
                        <CoveredContext.Provider value={repoViewCovered}>
                          {sessionState !== "loading" && (
                            <AnalysesPaneContext.Provider value={analysesPane}>
                              <RepoView
                                workspaces={workspaces.workspaces}
                                activeRoot={repo?.root}
                                onOpen={workspaces.open}
                                onNavigate={navigate}
                                onUiChange={workspaces.change}
                                onModules={workspaces.setModules}
                                onCreateOverview={() => setOverviewOpen(true)}
                              />
                            </AnalysesPaneContext.Provider>
                          )}
                        </CoveredContext.Provider>
                      </LlmConfiguredContext.Provider>
                    </AnalysisCatalogContext.Provider>
                  </div>
                  {active !== undefined && diffPath !== null && !showSettings && (
                    <ChangeScreen key={`${active.repo.root}:${diffPath}`} workspace={active} path={diffPath} onClose={closeDiff} />
                  )}
                  {showSettings && <Settings onSaved={refreshFromSettings} />}
                </div>
              </DiffContext.Provider>
            </main>
            <Toasts onOpenTask={openTask} />
          </div>
        </div>
        {rightSidebar.open && (
          <RightSidebar
            width={rightSidebar.width}
            onWidthChange={(width) => setRightSidebar((current) => ({ ...current, width }))}
            pane={rightSidebar.pane}
            onPaneChange={(pane) => setRightSidebar((current) => ({ ...current, pane }))}
            titleControls={titleActions}
            marks={marks}
            analyses={
              <LlmConfiguredContext.Provider value={llmConfigured}>
                <AnalysesPanel
                  workspace={active}
                  catalog={analysisCatalog}
                  overview={overview}
                  onCreateOverview={() => setOverviewOpen(true)}
                  onUiChange={(uiChange) => repo && change(repo.root, uiChange)}
                  collapsed={rightSidebar.collapsedAnalyses ?? []}
                  onCollapsedChange={(collapsedAnalyses) => setRightSidebar((current) => ({ ...current, collapsedAnalyses }))}
                />
              </LlmConfiguredContext.Provider>
            }
            tasks={<TasksPanel onOpenTask={openTask} />}
            overview={
              <OverviewPanel
                repoRoot={repo?.root}
                overview={overview}
                changed={overviewState?.kind === "changed"}
                onOpenDialog={() => setOverviewOpen(true)}
              />
            }
            changes={
              <ChangesPanel
                workspace={active}
                openPath={diffPath}
                onOpen={openDiff}
                switching={switching}
                onRefresh={() => repo && void refreshGit(repo.root)}
                onSwitch={(kind, name) => void switchTo(kind, name)}
              />
            }
          />
        )}
        {overviewOpen && repo && (
          <OverviewDialog
            repo={repo}
            overview={overview ?? null}
            onGenerated={(info) => {
              workspaces.setOverviewState(repo.root, { kind: "ready", info });
              setOverviewOpen(false);
              showOverviewPane();
            }}
            onClose={() => setOverviewOpen(false)}
          />
        )}
        {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
        {closeBlocked && (
          <ConfirmDialog
            title="Exit without saving?"
            description="An agent prompt edit cannot be saved. If you exit now, the edit is lost."
            action="Exit anyway"
            onConfirm={() => void getCurrentWindow().destroy()}
            onClose={() => setCloseBlocked(false)}
          />
        )}
      </div>
    </ConfirmationsContext.Provider>
  );
}

export default App;
