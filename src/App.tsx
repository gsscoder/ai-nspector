import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, GitBranch, Info, Search, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import AboutDialog from "@/components/AboutDialog";
import Notice from "@/components/Notice";
import RepoSidebar from "@/components/RepoSidebar";
import RepoView from "@/components/RepoView";
import Settings from "@/components/Settings";
import WindowControls from "@/components/WindowControls";
import { loadOverview } from "@/api";
import { LlmConfiguredContext } from "@/lib/llmConfigured";
import { getSettings } from "@/settingsApi";
import type { OverviewInfo, OverviewState, Repo } from "@/types";

function App() {
  const [showSettings, setShowSettings] = useState(false);
  const [repo, setRepo] = useState<Repo | null>(null);
  // undefined: not known yet or the load failed.
  const [overviewState, setOverviewState] = useState<OverviewState | undefined>(undefined);
  const [overviewNoticeDismissedFor, setOverviewNoticeDismissedFor] = useState<Repo | null>(null);
  // undefined: not known yet or the load failed.
  const [llmConfigured, setLlmConfigured] = useState<boolean | undefined>(undefined);
  const [llmNoticeDismissed, setLlmNoticeDismissed] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  // Bumped when the user clicks the active repo: its screen starts over.
  const [repoScreenResets, setRepoScreenResets] = useState(0);
  const repoRoot = repo?.root;
  // undefined: not known yet or the load failed; null: the repo has no usable overview.
  const overview: OverviewInfo | null | undefined =
    overviewState === undefined ? undefined : overviewState.kind === "ready" ? overviewState.info : null;

  useEffect(() => {
    setOverviewState(undefined);
    if (repoRoot === undefined) return;
    let stale = false;
    // Only a hint: when the load fails, the dialog still works and generation reports its own errors.
    loadOverview(repoRoot)
      .then((s) => !stale && setOverviewState(s))
      .catch(() => !stale && setOverviewState(undefined));
    return () => {
      stale = true;
    };
  }, [repoRoot]);

  // Claude needs a model and its key (the base URL is fixed); Azure needs a model, a resource name and a key.
  // For OpenAI-compatible servers the key is optional (local servers need none).
  const refreshLlmConfigured = useCallback(() => {
    getSettings()
      .then(({ active, configs }) => {
        const config = configs.find((c) => c.id === active);
        const configured =
          config !== undefined &&
          config.model !== "" &&
          (config.provider === "anthropic"
            ? config.hasApiKey
            : config.baseUrl !== "" && (config.provider !== "azure" || config.hasApiKey));
        setLlmConfigured(configured);
        if (configured) setLlmNoticeDismissed(false);
      })
      .catch(() => setLlmConfigured(undefined));
  }, []);

  useEffect(() => {
    if (!showSettings) refreshLlmConfigured();
  }, [showSettings, refreshLlmConfigured]);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header
        data-tauri-drag-region
        className="flex h-9 shrink-0 select-none items-center border-b bg-card/40 pl-2.5"
      >
        <h1 aria-label="ai-nspector" className="pointer-events-none flex flex-1 items-center">
          <Search aria-hidden className="size-4" />
        </h1>
        {repo?.branch && (
          <span
            data-tauri-drag-region
            className="mr-2 flex select-none items-center gap-1 text-xs text-muted-foreground"
          >
            <GitBranch className="size-3.5" />
            <span data-tauri-drag-region className="max-w-48 truncate">{repo.branch}</span>
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="mr-2 text-muted-foreground"
          onClick={() => setShowSettings(!showSettings)}
        >
          {showSettings ? <ArrowLeft /> : <Settings2 />}
          {showSettings ? "Back" : "Settings"}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="mr-2 text-muted-foreground"
          aria-label="About"
          title="About"
          onClick={() => setShowAbout(true)}
        >
          <Info />
        </Button>
        <WindowControls />
      </header>
      <div className="flex min-h-0 flex-1">
        <RepoSidebar
          activeRoot={repoRoot}
          onOpen={(r) => {
            setRepo(r);
            setShowSettings(false);
          }}
          onFocusActive={() => {
            setShowSettings(false);
            setRepoScreenResets((n) => n + 1);
          }}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          {!showSettings && repo !== null && llmConfigured === false && !llmNoticeDismissed && (
            <Notice tone="error" onDismiss={() => setLlmNoticeDismissed(true)}>
              The LLM is not configured. Core features need the AI and do not work until you choose a configuration in
              Settings, complete it and save it.
            </Notice>
          )}
          {!showSettings && repo !== null && overviewState?.kind === "missing" && overviewNoticeDismissedFor !== repo && (
            <Notice tone="warning" onDismiss={() => setOverviewNoticeDismissedFor(repo)}>
              This repo has no overview. AI answers are less precise. Use Create overview to create it.
            </Notice>
          )}
          {!showSettings && repo !== null && overviewState?.kind === "changed" && overviewNoticeDismissedFor !== repo && (
            <Notice tone="error" onDismiss={() => setOverviewNoticeDismissedFor(repo)}>
              The overview files of this repo are unverified or changed since this app wrote them. They could be edited,
              or the repo could be moved or cloned. The app does not send them to the AI. Review them, or use Create
              overview to write them again.
            </Notice>
          )}
          <main className={`flex flex-1 flex-col overflow-auto ${repo || showSettings ? "p-6" : "p-4"}`}>
            <div className="mx-auto min-h-0 w-full max-w-7xl flex-1">
              <div className={showSettings ? "hidden" : "h-full"}>
                <LlmConfiguredContext.Provider value={llmConfigured}>
                  <RepoView
                    repo={repo}
                    resetCount={repoScreenResets}
                    overview={overview}
                    onOpen={setRepo}
                    onOverviewChange={(info) => setOverviewState({ kind: "ready", info })}
                    onClose={() => setRepo(null)}
                  />
                </LlmConfiguredContext.Provider>
              </div>
              {showSettings && <Settings onSaved={refreshLlmConfigured} />}
            </div>
          </main>
        </div>
      </div>
      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
    </div>
  );
}

export default App;
