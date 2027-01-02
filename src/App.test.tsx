// Tests of the repo watch wiring in App.tsx: the catch-up after the start, the event handling and the failure notice.
// Also the git refresh of every open repo on window focus.
// Also the confirmation choices, the analyses pane, the agent context item, the way into Settings and back, and the back and forward arrows.
// Also the collapse of the repo list to the icon rail (plan "Collapsible repository list with an icon rail").
import { emit } from "@tauri-apps/api/event";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { onRepo, repoWith, startApp } from "@/test/app";
import { stubLayout, unmountBeforeMocksClear } from "@/test/dom";
import { makeAgentFile, makeModulesFile, makeRepo, makeRepoChanged, makeSession, makeSettingsView } from "@/test/fixtures";
import { callsOf, deferred, type CommandHandler } from "@/test/ipc";
import type { Repo } from "@/types";

unmountBeforeMocksClear();

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (element: HTMLElement) => act(async () => fireEvent.click(element));
const settingsScreen = () => screen.queryByRole("switch", { name: "Remove a repository" });

// The repo list and the settings, for the tests of the screen around the project.
const sidebarHandlers = {
  get_settings: () => makeSettingsView(),
  repo_head: () => null,
  list_repos: () => ({ categories: [], repos: [{ path: "/repo", missing: false }] }),
  save_session: () => null,
};

describe("App window focus", () => {
  it("reads the git state of every open repo again, not only of the active one", async () => {
    const rootOf = (args: unknown) =>
      typeof args === "object" && args !== null && "path" in args ? String(args.path) : "/repo";
    const { calls } = await startApp({
      load_session: () => makeSession({ ...onRepo, openRepos: [...onRepo.openRepos, { path: "/blog" }] }),
      open_repo: (args) => ({ ...repoWith(["a.ts"]), root: rootOf(args) }),
    });
    const before = callsOf(calls, "git_state").length;
    await act(() => emit("tauri://focus"));
    const read = callsOf(calls, "git_state").slice(before);
    expect(read.map((call) => call.args)).toEqual(
      expect.arrayContaining([{ repoPath: "/repo" }, { repoPath: "/blog" }]),
    );
    expect(read).toHaveLength(2);
  });
});

describe("App repo watch", () => {
  it("loads the analysis catalog once for all views", async () => {
    const { count } = await startApp();
    expect(count("list_analyses")).toBe(1);
  });

  it("scans and loads the views again after the watch started, as it missed the changes before", async () => {
    const { count } = await startApp();
    expect(count("open_repo")).toBe(2);
    expect(count("load_modules")).toBe(2);
  });

  it.each([
    { name: "lost events", change: { all: true } },
    { name: "a structural change without a path", change: { structural: true } },
    // the backend sends an edit of an agent file as structural, so the sizes and references are read again
    { name: "a structural change of an agent context file", change: { paths: [".claude/agents/x.md"], structural: true } },
  ])("refreshes git and scans again for $name", async ({ change }) => {
    const { count } = await startApp();
    const before = { git: count("git_state"), scan: count("open_repo") };
    await act(() => emit("repo-changed", makeRepoChanged(change)));
    expect(count("git_state")).toBe(before.git + 1);
    expect(count("open_repo")).toBe(before.scan + 1);
  });

  it("scans again when a listed agent context file changes in place", async () => {
    // the backend does not know that an instruction file names this doc, so the event is not structural
    const agentContext = [makeAgentFile("docs/style.md", { group: "knowledge" })];
    const { count } = await startApp({ open_repo: () => ({ ...repoWith(["a.ts"]), agentContext }) });
    const before = count("open_repo");
    await act(() => emit("repo-changed", makeRepoChanged({ paths: ["docs/other.md"] })));
    expect(count("open_repo")).toBe(before);
    await act(() => emit("repo-changed", makeRepoChanged({ paths: ["docs/style.md"] })));
    expect(count("open_repo")).toBe(before + 1);
  });

  it("scans again when the target of a listed link changes in place", async () => {
    const agentContext = [makeAgentFile("CLAUDE.md", { linkTarget: "docs/agents.md" })];
    const { count } = await startApp({ open_repo: () => ({ ...repoWith(["a.ts"]), agentContext }) });
    const before = count("open_repo");
    await act(() => emit("repo-changed", makeRepoChanged({ paths: ["docs/agents.md"] })));
    expect(count("open_repo")).toBe(before + 1);
  });

  it("runs one scan at a time and one more for all changes during it", async () => {
    const running = deferred<Repo>();
    const last = deferred<Repo>();
    const pending = [running, last];
    const scanned = repoWith(["a.ts"]);
    let queue = false;
    const { count } = await startApp({ open_repo: () => (queue ? pending.shift()?.promise : scanned) });
    queue = true;
    const before = count("open_repo");
    for (let i = 0; i < 3; i++) await act(() => emit("repo-changed", makeRepoChanged({ structural: true })));
    expect(count("open_repo")).toBe(before + 1);
    await act(async () => running.resolve(repoWith(["a.ts", "b.ts"])));
    expect(count("open_repo")).toBe(before + 2);
    await act(async () => last.resolve(repoWith(["a.ts", "b.ts", "c.ts"])));
    screen.getByText(/3 files/);
    expect(count("open_repo")).toBe(before + 2);
  });

  it("scans again after a failed scan with changes during it", async () => {
    const failing = deferred<Repo>();
    const answers = [failing.promise, repoWith(["a.ts", "b.ts"])];
    let queue = false;
    await startApp({ open_repo: () => (queue ? answers.shift() : repoWith(["a.ts"])) });
    queue = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(() => emit("repo-changed", makeRepoChanged({ structural: true })));
    await act(() => emit("repo-changed", makeRepoChanged({ structural: true })));
    await act(async () => failing.reject("no access"));
    screen.getByText(/2 files/);
  });

  it("shows a notice when the watch fails", async () => {
    await startApp({
      watch_repo: () => {
        throw "no watches left";
      },
    });
    screen.getByText(/no watches left/);
  });
});

describe("App confirmations", () => {
  const removeSwitch = () => screen.getByRole("switch", { name: "Remove a repository" });

  async function turnOff(save: CommandHandler) {
    const app = await startApp({
      load_session: () => makeSession({ openRepos: [{ path: "/repo" }], activeRepo: "/repo", settingsOpen: true }),
      get_settings: () => makeSettingsView(),
      save_confirmation: save,
    });
    await click(removeSwitch());
    return app;
  }

  it("saves a choice and shows it", async () => {
    const { calls } = await turnOff(() => null);
    expect(callsOf(calls, "save_confirmation").map((c) => c.args)).toEqual([{ id: "removeRepo", ask: false }]);
    expect(removeSwitch().getAttribute("aria-checked")).toBe("false");
  });

  it("keeps the question and tells when the choice was not saved", async () => {
    await turnOff(() => {
      throw "Disk full";
    });
    screen.getByText("The confirmation choice was not saved. Disk full");
    expect(removeSwitch().getAttribute("aria-checked")).toBe("true");
  });
});

const analysisOf = (id: string) => ({
  id,
  name: id,
  category: { id: "design", name: "Design" },
  hint: "",
  description: "",
});

describe("App analyses pane", () => {
  const handlers = {
    load_modules: () =>
      makeModulesFile({ modules: [{ id: "core", name: "core", purpose: "", files: [{ path: "a.ts", primary: true }] }] }),
    list_analyses: () => [analysisOf("slop"), analysisOf("over"), { ...analysisOf("bugs"), category: { id: "defects", name: "Defects" } }],
    save_session: () => null,
  };

  it("keeps a collapsed category over a restart", async () => {
    const { calls } = await startApp({
      ...handlers,
      load_session: () =>
        makeSession({ ...onRepo, rightSidebar: { open: true, pane: "analyses", collapsedAnalyses: ["design"] } }),
    });
    const design = screen.getByRole("button", { name: /^Design/, expanded: false });
    expect(screen.queryByText("slop")).toBeNull();
    fireEvent.click(design);
    screen.getByText("slop");
    await waitFor(() => expect(callsOf(calls, "save_session").length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(callsOf(calls, "save_session").slice(-1)[0]?.args).toMatchObject({
        ui: { rightSidebar: { collapsedAnalyses: [] } },
      }),
    );
  });

});

describe("App overview notice", () => {
  it.each(["missing", "changed"])("opens the Overview pane from the notice of a %s overview", async (kind) => {
    await startApp({ load_overview: () => ({ kind }), save_session: () => null });
    await click(button("Show the Overview pane"));
    screen.getByRole("heading", { name: "Overview" });
  });
});

describe("App agent context", () => {
  it("opens the first agent file from the project menu and saves it in the session", async () => {
    const { calls } = await startApp({
      open_repo: () => ({
        ...repoWith(["a.ts"]),
        agentContext: ["AGENTS.md", "CLAUDE.md"].map((path) => makeAgentFile(path)),
      }),
      save_session: () => null,
    });
    const current = () => within(screen.getByRole("navigation", { name: "Location" })).getByTitle("Agent context");
    fireEvent.click(within(screen.getByRole("navigation", { name: "Location" })).getByTitle("frontend (root)"));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Agent context" })));
    expect(current().getAttribute("aria-current")).toBe("page");
    await waitFor(() =>
      expect(callsOf(calls, "save_session").slice(-1)[0]?.args).toMatchObject({
        ui: { openRepos: [{ path: "/repo", contextFile: "AGENTS.md" }] },
      }),
    );
  });
});

describe("App settings navigation", () => {
  const gear = () => button("Settings");
  const pill = () => button("Back to app");
  const location = () => screen.queryByRole("navigation", { name: "Location" });

  it("opens Settings from the gear, with the pill in place of the path", async () => {
    // the repo list stays, so a click on a repo is a second way out
    await startApp(sidebarHandlers);
    expect(location()).not.toBeNull();
    expect(gear().getAttribute("aria-pressed")).toBe("false");
    await click(gear());
    expect(settingsScreen()).not.toBeNull();
    expect(gear().getAttribute("aria-pressed")).toBe("true");
    pill();
    expect(location()).toBeNull();
    screen.getByTitle("/repo");
  });

  it("closes Settings from the pill and shows the path again", async () => {
    await startApp(sidebarHandlers);
    await click(gear());
    await click(pill());
    expect(settingsScreen()).toBeNull();
    expect(screen.queryByRole("button", { name: "Back to app" })).toBeNull();
    expect(location()).not.toBeNull();
  });

  it("keeps Settings that opened during the load open, though the saved session had them closed", async () => {
    // the restore ends late for a large repo; it must not take the screen away from the user
    const opened = deferred<Repo>();
    const { count } = await startApp({ ...sidebarHandlers, open_repo: () => opened.promise }, 0);
    await click(gear());
    await act(async () => opened.resolve(repoWith(["a.ts"])));
    await waitFor(() => expect(count("watch_repo")).toBe(1));
    expect(settingsScreen()).not.toBeNull();
    expect(gear().getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the pill without an open repo", async () => {
    // there is no path to replace, but the user still needs the way back
    await startApp({ ...sidebarHandlers, load_session: () => makeSession() }, 0);
    expect(location()).toBeNull();
    await click(gear());
    expect(settingsScreen()).not.toBeNull();
    pill();
  });
});

describe("App back and forward", () => {
  const rootOf = (args: unknown) =>
    typeof args === "object" && args !== null && "path" in args && typeof args.path === "string" ? args.path : "/repo";
  const start = () =>
    startApp({
      load_session: () => makeSession({ ...onRepo, openRepos: [...onRepo.openRepos, { path: "/blog" }] }),
      open_repo: (args) => ({ ...repoWith(["a.ts"]), root: rootOf(args), name: rootOf(args).slice(1) }),
      get_settings: () => makeSettingsView(),
      repo_head: () => null,
      list_repos: () => ({
        categories: [],
        repos: ["/repo", "/blog"].map((path) => ({ path, missing: false })),
      }),
      save_session: () => null,
    });
  const pressAlt = (key: string) => act(async () => fireEvent.keyDown(document.body, { key, altKey: true }));
  const releaseMouse = (side: number) => act(async () => fireEvent.mouseUp(document.body, { button: side }));
  const row = (root: string) => screen.getByTitle(root);
  const isActive = (root: string) => row(root).getAttribute("aria-current") === "page";
  // only the project screen has the tabs
  const projectScreen = () => screen.queryByRole("button", { name: "Graph" });

  it("has no place to go after the start", async () => {
    await start();
    expect(button("Back").disabled).toBe(true);
    expect(button("Forward").disabled).toBe(true);
  });

  it("goes back from Settings to the project and forward again", async () => {
    await start();
    await click(button("Settings"));
    await click(button("Back"));
    expect(settingsScreen()).toBeNull();
    expect(projectScreen()).not.toBeNull();
    expect(button("Back").disabled).toBe(true);
    await click(button("Forward"));
    expect(settingsScreen()).not.toBeNull();
    expect(button("Forward").disabled).toBe(true);
  });

  it("does not save the focus of an arrow, as it is disabled after the next start", async () => {
    const { calls } = await start();
    await click(button("Settings"));
    act(() => button("Settings").focus());
    act(() => button("Back").focus());
    const saved = () => callsOf(calls, "save_session").pop()?.args;
    await waitFor(() => expect(saved()).toMatchObject({ ui: { settingsOpen: true, focusId: "sidebar:settings" } }));
  });

  it("goes back from the repo screen to the project", async () => {
    await start();
    await click(row("/repo")); // a click on the active repo shows its repo screen
    expect(projectScreen()).toBeNull();
    await click(button("Back"));
    expect(projectScreen()).not.toBeNull();
  });

  it("goes back over a repo switch", async () => {
    await start();
    await click(row("/blog"));
    expect(isActive("/blog")).toBe(true);
    await click(button("Back"));
    expect(isActive("/repo")).toBe(true);
    expect(projectScreen()).not.toBeNull();
  });

  it("skips a repo that closed", async () => {
    await start();
    await click(row("/blog"));
    await click(button("Settings"));
    const item = row("/blog").closest("li");
    if (item === null) throw new Error("no row for /blog");
    await click(within(item).getByRole("button", { name: "Repository options" }));
    await click(button("Close repo"));
    await click(button("Back"));
    expect(settingsScreen()).toBeNull();
    expect(isActive("/repo")).toBe(true);
  });

  it("makes no step for a tab", async () => {
    await start();
    await click(button("Graph"));
    expect(button("Graph").getAttribute("aria-pressed")).toBe("true");
    expect(button("Back").disabled).toBe(true);
  });

  it("follows Alt with an arrow key and the side buttons of the mouse", async () => {
    await start();
    await click(button("Settings"));
    await pressAlt("ArrowLeft");
    expect(settingsScreen()).toBeNull();
    await pressAlt("ArrowRight");
    expect(settingsScreen()).not.toBeNull();
    await releaseMouse(3);
    expect(settingsScreen()).toBeNull();
    await releaseMouse(4);
    expect(settingsScreen()).not.toBeNull();
  });

  it("returns the focus of a diff reached by a step to its own row, not to the button of a later diff", async () => {
    stubLayout("[hidden]");
    await startApp({
      load_session: () => makeSession({ ...onRepo, rightSidebar: { open: true, pane: "changes" } }),
      open_repo: () => ({ ...repoWith(["a.ts"]), agentContext: [makeAgentFile("AGENTS.md")] }),
      git_state: () => ({
        branch: "main",
        commit: null,
        committedAt: null,
        changes: { files: ["a.ts", "AGENTS.md"].map((path) => ({ path, status: "modified" })), total: 2 },
      }),
      read_file: () => "text",
      save_session: () => null,
    });
    await click(screen.getByTitle("a.ts"));
    const projectItem = () => within(screen.getByRole("navigation", { name: "Location" })).getByTitle("frontend (root)");
    await click(projectItem()); // closes the diff
    await click(projectItem()); // opens the menu
    await click(screen.getByRole("menuitem", { name: "Agent context" }));
    await click(button("Open in diff view"));
    for (let i = 0; i < 3; i++) await click(button("Back"));
    await click(button("Close diff"));
    expect(document.activeElement?.getAttribute("data-focus-id")).toBe("change:a.ts");
  });

  it("ignores the shortcuts while a dialog is open", async () => {
    await start();
    await click(row("/blog"));
    await click(button("About"));
    screen.getByRole("dialog");
    await pressAlt("ArrowLeft");
    await releaseMouse(3);
    expect(row("/blog").getAttribute("aria-current")).toBe("page");
  });
});

// jsdom loads no CSS, so the `hidden` class of the list wrapper and `aria-expanded` stand for visibility.
describe("App left sidebar", () => {
  const sessionWith = (sidebarCollapsed?: boolean) => () => makeSession({ ...onRepo, sidebarCollapsed });
  const toggle = () => button("Left sidebar");
  const rail = () => button("Repositories");
  const row = () => screen.getByTitle("/repo");
  const isHidden = (element: HTMLElement) => element.closest(".hidden") !== null;
  const location = () => screen.getByRole("navigation", { name: "Location" });
  const precedes = (first: HTMLElement, second: HTMLElement) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  function expectCollapsed(collapsed: boolean) {
    expect(isHidden(row())).toBe(collapsed);
    expect(rail().getAttribute("aria-expanded")).toBe(String(!collapsed));
    expect(toggle().getAttribute("title")).toBe("Toggle sidebar (Ctrl+B)");
  }

  it("collapses and expands the list with the toggle and keeps it mounted", async () => {
    // a remount would lose the width, the scroll state and a running AI category name
    await startApp(sidebarHandlers);
    const mounted = row();
    expectCollapsed(false);
    expect(toggle().getAttribute("data-focus-id")).toBe("title:left-sidebar");
    await click(toggle());
    expectCollapsed(true);
    await click(toggle());
    expectCollapsed(false);
    expect(row()).toBe(mounted);
  });

  it("collapses and expands the list with the Repositories button of the rail", async () => {
    await startApp(sidebarHandlers);
    expect(rail().getAttribute("data-focus-id")).toBe("rail:repositories");
    await click(rail());
    expectCollapsed(true);
    expect(isHidden(rail())).toBe(false);
    await click(rail());
    expectCollapsed(false);
  });

  it("collapses and expands the list with Ctrl+B only", async () => {
    await startApp(sidebarHandlers);
    const press = (modifiers: KeyboardEventInit) =>
      act(async () => fireEvent.keyDown(document.body, { key: "b", ...modifiers }));
    await press({});
    await press({ ctrlKey: true, shiftKey: true });
    await press({ ctrlKey: true, altKey: true });
    expectCollapsed(false);
    await press({ ctrlKey: true });
    expectCollapsed(true);
    await press({ ctrlKey: true });
    expectCollapsed(false);
  });

  it("hides and shows the right sidebar with Ctrl+L", async () => {
    await startApp(sidebarHandlers);
    const rightToggle = () => button("Sidebar");
    expect(rightToggle().getAttribute("title")).toBe("Toggle right sidebar (Ctrl+L)");
    const before = rightToggle().getAttribute("aria-pressed");
    const press = () => act(async () => fireEvent.keyDown(document.body, { key: "l", ctrlKey: true }));
    await press();
    expect(rightToggle().getAttribute("aria-pressed")).not.toBe(before);
    await press();
    expect(rightToggle().getAttribute("aria-pressed")).toBe(before);
  });

  it("moves the toggle and the arrows from the sidebar strip to the header, before the path", async () => {
    await startApp(sidebarHandlers);
    expect(toggle().closest("aside")).not.toBeNull();
    expect(button("Back").closest("aside")).not.toBeNull();
    await click(toggle());
    expect(toggle().closest("header")).not.toBeNull();
    expect(precedes(toggle(), button("Back"))).toBe(true);
    expect(precedes(button("Back"), button("Forward"))).toBe(true);
    expect(precedes(button("Forward"), location())).toBe(true);
    // the app mark stays in the sidebar in both states
    expect(screen.getByRole("heading", { name: "Code Probe" }).closest("aside")).not.toBeNull();
  });

  it("keeps Settings, About, Back and Forward usable while collapsed", async () => {
    // the rail and the header must not lose an app action with the list
    await startApp(sidebarHandlers);
    await click(toggle());
    for (const name of ["Settings", "About", "Back", "Forward"]) expect(isHidden(button(name))).toBe(false);
    expect(precedes(button("About"), button("Settings"))).toBe(true);

    await click(button("Settings"));
    expect(button("Settings").getAttribute("aria-pressed")).toBe("true");
    expect(precedes(toggle(), button("Back to app"))).toBe(true);
    expect(precedes(button("Forward"), button("Back to app"))).toBe(true);
    await click(button("Back"));
    expect(button("Settings").getAttribute("aria-pressed")).toBe("false");
    await click(button("Forward"));
    expect(button("Settings").getAttribute("aria-pressed")).toBe("true");
    await click(button("About"));
    screen.getByRole("dialog");
  });

  it("keeps the focus on the toggle, which remounts in the other parent", async () => {
    stubLayout("[hidden], .hidden");
    await startApp(sidebarHandlers);
    for (const parent of ["header", "aside"]) {
      act(() => toggle().focus());
      await click(toggle());
      await waitFor(() => expect(document.activeElement).toBe(toggle()));
      expect(toggle().closest(parent)).not.toBeNull();
    }
  });

  it("restores a collapsed list from the session and saves the change", async () => {
    const { calls } = await startApp({ ...sidebarHandlers, load_session: sessionWith(true) });
    const saved = () => callsOf(calls, "save_session").pop()?.args;
    expectCollapsed(true);
    await click(toggle());
    expectCollapsed(false);
    // the backend omits a false value, so an absent field and false are the same
    await waitFor(() => {
      expect(saved()).toMatchObject({ ui: { activeRepo: "/repo" } });
      expect(saved()).not.toMatchObject({ ui: { sidebarCollapsed: true } });
    });
    await click(toggle());
    await waitFor(() => expect(saved()).toMatchObject({ ui: { sidebarCollapsed: true } }));
  });

  it("shows the list for a session without the field", async () => {
    // sessions saved before this feature have no sidebarCollapsed
    await startApp({ ...sidebarHandlers, load_session: sessionWith(undefined) });
    expectCollapsed(false);
  });
});

describe("App unsaved results", () => {
  const results = [
    {
      kind: "modules",
      command: "generate_modules",
      identify: "Identify modules",
      tab: "Modules",
      result: makeModulesFile({ saveError: "disk full" }),
    },
    {
      kind: "flows",
      command: "generate_flows",
      identify: "Identify LLM flows",
      tab: "Flows",
      result: {
        project: "package.json",
        cacheKey: "k",
        model: "test-model",
        generatedAt: "2026-12-18T00:00:00Z",
        candidates: [],
        unmatched: [],
        flows: [],
        outdated: false,
        saveError: "disk full",
      },
    },
  ];
  const outdated = () => screen.queryByText(/^Outdated/);

  async function identify({ command, identify, tab, result }: (typeof results)[number]) {
    let scanned = repoWith(["a.ts"]);
    const { count } = await startApp({
      open_repo: () => scanned,
      load_overview: () => ({ kind: "ready", info: { generatedAt: "2026-12-01T00:00:00Z", files: [] } }),
      load_flows: () => null,
      [command]: () => result,
    });
    await click(button(tab));
    await click(button(identify));
    screen.getByText("Not saved");
    expect(outdated()).toBeNull();
    const change = (next: Repo, paths: string[]) => {
      scanned = next;
      return act(() => emit("repo-changed", makeRepoChanged({ paths, structural: true })));
    };
    return { count, change };
  }

  it.each(results)("marks unsaved $kind as outdated after a file change", async (unsaved) => {
    const { change } = await identify(unsaved);
    await change(repoWith(["a.ts"]), ["a.ts"]);
    expect(outdated()).not.toBeNull();
  });

  it.each(results)("marks unsaved $kind as outdated after a new commit", async (unsaved) => {
    const { change } = await identify(unsaved);
    await change({ ...repoWith(["a.ts"]), commit: "b" }, []);
    expect(outdated()).not.toBeNull();
  });

  it.each(results)("keeps unsaved $kind while a scan drops the project for a short time", async (unsaved) => {
    const { change } = await identify(unsaved);
    await change(makeRepo(), ["a.ts"]);
    await change(repoWith(["a.ts"]), ["a.ts"]);
    // the only project is gone, so the repo screen shows; back to the project from its card
    const card = document.querySelector<HTMLElement>(`[data-focus-id="project:package.json"]`);
    if (card) await click(card);
    screen.getByText("Not saved");
    expect(outdated()).not.toBeNull();
  });
});
