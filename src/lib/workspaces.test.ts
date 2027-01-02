// Tests of the workspace session round trip in workspaces.ts: restore, open, relocate and close of repos.
// Sources: the comments and code of src/lib/workspaces.ts, the command names in src/api.ts.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useWorkspaces, moduleKey, type RepoPlace } from "@/lib/workspaces";
import { makeAgentFile, makeModulesFile, makeProject, makeRepo, makeRepoChanged } from "@/test/fixtures";
import { callsOf, deferred, mockCommands, queued } from "@/test/ipc";
import type { GitState, ModulesFile, Project, Repo, RepoLocation } from "@/types";

const SHOP = "/repos/shop";
const BLOG = "/repos/blog";
const MOVED = "/moved/shop";

const repoAt = (root: string, projects: Project[]) => makeRepo({ root, name: root, projects, commit: "aaa111" });

const withAgentFiles = (repo: Repo, ...paths: string[]): Repo => ({
  ...repo,
  agentContext: paths.map((path) => makeAgentFile(path)),
});

const gitAt = (commit: string): GitState => ({ branch: "main", commit, committedAt: null, changes: null });

// A location with every saved field set, so a lost field shows in the comparison.
const fullLocation = (path: string): RepoLocation => ({
  path,
  projectId: "web",
  moduleId: "checkout",
  tab: "flows",
  file: "src/checkout.ts",
  flow: "flow-1",
});

// open_repo answers for the given repos and rejects every other path, as the backend does for a missing folder.
function mockRepos(...repos: Repo[]) {
  return mockCommands({
    open_repo: (args) => {
      const found = repos.find((r) => typeof args === "object" && args !== null && "path" in args && r.root === args.path);
      return found ?? Promise.reject("folder not found");
    },
    load_overview: () => ({ kind: "missing" }),
  });
}

async function renderRestored(locations: RepoLocation[], activeRepo: string | undefined) {
  const hook = renderHook(() => useWorkspaces());
  await act(() => hook.result.current.restore(locations, activeRepo));
  return hook;
}

// Renders the hook with the repos opened in order, without a saved location.
async function renderOpened(...repos: Repo[]) {
  const hook = renderHook(() => useWorkspaces());
  await act(async () => repos.forEach((repo) => hook.result.current.open(repo)));
  return hook;
}

describe("workspace session round trip", () => {
  beforeEach(() => {
    mockRepos(repoAt(SHOP, [makeProject("web"), makeProject("api")]), repoAt(BLOG, [makeProject("site")]));
  });

  it("keeps a repo that failed to open in locations and clears the active repo when it was the active one", async () => {
    // the user can locate a moved repo only while it stays in the session
    const missing: RepoLocation = { path: "/repos/gone", projectId: "x", tab: "graph" };

    const { result } = await renderRestored([fullLocation(SHOP), missing], "/repos/gone");

    expect(result.current.workspaces.map((w) => w.repo.root)).toEqual([SHOP]);
    expect(result.current.locations).toContainEqual(missing);
    expect(result.current.activeRoot).toBeNull();
  });

  it("falls back to the repo screen when the saved project no longer exists", async () => {
    // a stale id must not open a view of a project that is gone
    const { result } = await renderRestored([{ ...fullLocation(SHOP), projectId: "deleted" }], SHOP);

    expect(result.current.active?.projectId).toBeNull();
    expect(result.current.active?.moduleId).toBeNull();
  });

  it("keeps a saved module id whose project still exists, even when the module is gone", async () => {
    // pins the current behavior: the workspace does not know the modules yet, so it cannot check the module id
    // (the comment at workspaces.ts:61 says ids that no longer exist fall back)
    const { result } = await renderRestored([{ ...fullLocation(SHOP), moduleId: "deleted-module" }], SHOP);

    expect(result.current.active?.projectId).toBe("web");
    expect(result.current.active?.moduleId).toBe("deleted-module");
  });

  it("selects the only openable project when a repo opens without a saved location", async () => {
    // one project means no choice to make on the repo screen; sample projects cannot open
    const { result } = await renderOpened(repoAt(BLOG, [makeProject("site"), makeProject("fixtures", { sample: true })]));

    expect(result.current.activeRoot).toBe(BLOG);
    expect(result.current.active?.projectId).toBe("site");
    expect(result.current.active?.moduleId).toBeNull();
  });

  it("gives back the restored locations of the opened repos unchanged", async () => {
    // the session saved after a restore must equal the session read, or every start loses state
    const locations = [fullLocation(SHOP), { path: BLOG, projectId: "site" }];

    const { result } = await renderRestored(locations, BLOG);

    expect(result.current.locations).toEqual(locations);
    expect(result.current.activeRoot).toBe(BLOG);
  });

  it("restores the saved project, module, tab, file and flow when a relocated repo opens at its new path", async () => {
    // a moved folder must open where the user left it
    const { result } = await renderRestored([fullLocation(SHOP)], SHOP);

    act(() => result.current.relocate(SHOP, MOVED));
    expect(result.current.workspaces).toEqual([]);
    expect(result.current.activeRoot).toBeNull();
    await act(async () => result.current.open(repoAt(MOVED, [makeProject("web"), makeProject("api")])));

    const active = result.current.active;
    expect(active?.repo.root).toBe(MOVED);
    expect(active?.projectId).toBe("web");
    expect(active?.moduleId).toBe("checkout");
    expect(active?.tabs).toEqual({ web: "flows" });
    expect(active?.files).toEqual({ [moduleKey("web", "checkout")]: "src/checkout.ts" });
    expect(active?.flows).toEqual({ web: "flow-1" });
    expect(result.current.locations).toEqual([fullLocation(MOVED)]);
  });

  it("clears the active repo when the active repo closes", async () => {
    // no view may keep showing a closed repo
    const { result } = await renderRestored([fullLocation(SHOP), { path: BLOG }], SHOP);

    act(() => result.current.close(SHOP));

    expect(result.current.activeRoot).toBeNull();
    expect(result.current.workspaces.map((w) => w.repo.root)).toEqual([BLOG]);
  });
});

describe("restore with a repo opened during the load", () => {
  const saved = [fullLocation(SHOP), { path: "/repos/gone" }];
  const roots = (workspaces: { repo: Repo }[]) => workspaces.map((w) => w.repo.root);

  it("keeps the opened repo, keeps it active, and changes nothing on a second restore", async () => {
    // a repo that the user opens while a slow restore runs must not vanish or lose the screen
    const shop = repoAt(SHOP, [makeProject("web")]);
    const slow = deferred<Repo>();
    mockCommands({
      open_repo: (args) =>
        typeof args === "object" && args !== null && "path" in args && args.path === SHOP
          ? slow.promise
          : Promise.reject("folder not found"),
      load_overview: () => ({ kind: "missing" }),
    });
    const { result } = renderHook(() => useWorkspaces());

    await act(async () => {
      const restored = result.current.restore(saved, SHOP);
      result.current.open(repoAt(BLOG, [makeProject("site")]));
      slow.resolve(shop);
      await restored;
    });

    expect(roots(result.current.workspaces)).toEqual([SHOP, BLOG]);
    expect(result.current.activeRoot).toBe(BLOG);
    const locations = result.current.locations;

    await act(() => result.current.restore(saved, SHOP));

    expect(roots(result.current.workspaces)).toEqual([SHOP, BLOG]);
    expect(result.current.activeRoot).toBe(BLOG);
    expect(result.current.locations).toEqual(locations);
  });

  it("keeps one workspace, with the user's place, for a saved repo that the user opened first", async () => {
    // the saved location must not add a second entry or move the user
    const shop = repoAt(SHOP, [makeProject("web"), makeProject("api")]);
    mockRepos(shop);
    const { result } = await renderOpened(shop);
    act(() => result.current.navigate(SHOP, "api"));

    await act(() => result.current.restore([fullLocation(SHOP)], SHOP));

    expect(roots(result.current.workspaces)).toEqual([SHOP]);
    expect(result.current.active?.projectId).toBe("api");
    expect(result.current.locations).toHaveLength(1);
  });
});

describe("rescan of a closed repo", () => {
  it("does not open the repo again for a request queued during the scan", async () => {
    // open_repo registers the repo in the backend, so one more pass would bring a closed repo back
    const shop = repoAt(SHOP, [makeProject("web")]);
    const scanned = deferred<Repo>();
    const calls = mockCommands({ open_repo: () => scanned.promise, load_overview: () => ({ kind: "missing" }) });
    const { result } = await renderOpened(shop);

    let done = Promise.resolve();
    act(() => {
      done = result.current.rescan(SHOP);
      void result.current.rescan(SHOP);
    });
    act(() => result.current.close(SHOP));
    await act(async () => {
      scanned.resolve(shop);
      await done;
    });

    expect(callsOf(calls, "open_repo")).toHaveLength(1);
    expect(result.current.workspaces).toEqual([]);
  });
});

describe("git refresh", () => {
  it("keeps the repo while the commit is the one scanned, and loads the git state", async () => {
    // a refresh on every focus must not scan again when nothing was committed
    const calls = mockCommands({ git_state: () => gitAt("aaa111"), open_repo: () => repoAt(SHOP, []), load_overview: () => ({ kind: "missing" }) });
    const { result } = await renderOpened(repoAt(SHOP, [makeProject("web")]));

    await act(() => result.current.refreshGit(SHOP));

    expect(result.current.active?.git).toEqual(gitAt("aaa111"));
    expect(callsOf(calls, "open_repo")).toEqual([]);
  });

  it("scans again on a new commit, keeps the views and replaces the repo", async () => {
    // a commit or checkout in a terminal changes the files the views show
    const rescanned = { ...repoAt(SHOP, [makeProject("web"), makeProject("api")]), commit: "bbb222" };
    let head = "aaa111";
    mockCommands({ git_state: () => gitAt(head), open_repo: () => rescanned, load_overview: () => ({ kind: "missing" }) });
    const { result } = await renderOpened(repoAt(SHOP, [makeProject("web")]));
    act(() => result.current.navigate(SHOP, "web", "checkout"));
    head = "bbb222";

    await act(() => result.current.refreshGit(SHOP));

    expect(result.current.active?.repo).toEqual(rescanned);
    expect(result.current.active?.projectId).toBe("web");
    expect(result.current.active?.moduleId).toBe("checkout");
    expect(result.current.active?.visitedProjects).toEqual(["web"]);
  });

  it("falls back to the repo screen when the open project is gone after the scan", async () => {
    // the other branch has no such project; its view must not stay selected
    const rescanned = { ...repoAt(SHOP, [makeProject("api"), makeProject("docs")]), commit: "bbb222" };
    let head = "aaa111";
    mockCommands({ git_state: () => gitAt(head), open_repo: () => rescanned, load_overview: () => ({ kind: "missing" }) });
    const { result } = await renderOpened(repoAt(SHOP, [makeProject("web"), makeProject("api")]));
    act(() => result.current.navigate(SHOP, "web", "checkout"));
    head = "bbb222";

    await act(() => result.current.refreshGit(SHOP));

    expect(result.current.active?.repo.commit).toBe("bbb222");
    expect(result.current.active?.projectId).toBeNull();
    expect(result.current.active?.moduleId).toBeNull();
  });

  it("sets git to undefined when the load fails and keeps the repo", async () => {
    // a broken git must not close or change the repo
    mockCommands({ git_state: () => Promise.reject("git failed"), load_overview: () => ({ kind: "missing" }) });
    const { result } = await renderOpened(repoAt(SHOP, [makeProject("web")]));

    await act(() => result.current.refreshGit(SHOP));

    expect(result.current.active?.git).toBeUndefined();
    expect(result.current.active?.repo.commit).toBe("aaa111");
  });

  it("ignores an older answer that arrives after the newest one", async () => {
    // a slow status of a large repo must not overwrite the state read later
    const older = deferred<GitState>();
    const newer = deferred<GitState>();
    const answers = [older, newer];
    mockCommands({
      git_state: () => answers.shift()?.promise,
      open_repo: () => ({ ...repoAt(SHOP, [makeProject("web")]), commit: "ccc333" }),
      load_overview: () => ({ kind: "missing" }),
    });
    const { result } = await renderOpened(repoAt(SHOP, [makeProject("web")]));
    // the open call started the older request

    await act(async () => {
      const refresh = result.current.refreshGit(SHOP);
      newer.resolve(gitAt("aaa111"));
      await refresh;
      older.resolve(gitAt("ccc333"));
    });

    expect(result.current.active?.git).toEqual(gitAt("aaa111"));
    expect(result.current.active?.repo.commit).toBe("aaa111");
  });
});

describe("git of the open repos", () => {
  it("gives the git of any open repo, and undefined while it loads or when the repo is closed", async () => {
    // the sidebar shows every open repo, not only the active one
    const shop = deferred<GitState | null>();
    const blog = deferred<GitState | null>();
    mockCommands({ git_state: queued([shop, blog]), load_overview: () => ({ kind: "missing" }) });
    const { result } = await renderOpened(repoAt(SHOP, []), { ...repoAt(BLOG, []), commit: null });
    expect(result.current.activeRoot).toBe(BLOG);
    expect(result.current.gitOf(SHOP)).toBeUndefined();

    await act(async () => {
      shop.resolve(gitAt("aaa111"));
      blog.resolve(null);
    });
    expect(result.current.gitOf(SHOP)).toEqual(gitAt("aaa111"));
    expect(result.current.gitOf(BLOG)).toBeNull();

    act(() => result.current.close(SHOP));
    expect(result.current.gitOf(SHOP)).toBeUndefined();
  });

  it("refreshes every open repo and keeps the identity of the action", async () => {
    let head = gitAt("aaa111");
    const calls = mockCommands({ git_state: () => head, load_overview: () => ({ kind: "missing" }) });
    const { result } = await renderOpened(repoAt(SHOP, []), repoAt(BLOG, []));
    const { refreshAllGit } = result.current;
    const before = callsOf(calls, "git_state").length;
    head = { ...head, branch: "develop" };

    await act(async () => refreshAllGit());

    expect(callsOf(calls, "git_state").slice(before).map((c) => c.args)).toEqual([{ repoPath: SHOP }, { repoPath: BLOG }]);
    expect(result.current.gitOf(SHOP)?.branch).toBe("develop");
    expect(result.current.gitOf(BLOG)?.branch).toBe("develop");
    expect(result.current.refreshAllGit).toBe(refreshAllGit);
  });
});

describe("open diff", () => {
  const openShop = async () => {
    mockRepos(repoAt(SHOP, [makeProject("web")]), repoAt(BLOG, [makeProject("site")]));
    const hook = await renderOpened(repoAt(SHOP, [makeProject("web")]));
    act(() => hook.result.current.change(SHOP, { kind: "diff", path: "web/a.ts" }));
    return hook;
  };

  it("starts closed and opens a path on request", async () => {
    const { result } = await openShop();
    expect(result.current.active?.diffPath).toBe("web/a.ts");
    act(() => result.current.change(SHOP, { kind: "diff", path: null }));
    expect(result.current.active?.diffPath).toBeNull();
  });

  it("closes on every navigation", async () => {
    // the diff replaces the repo view, so going to a project or module must show that view
    const { result } = await openShop();
    act(() => result.current.navigate(SHOP, "web", "checkout"));
    expect(result.current.active?.diffPath).toBeNull();
  });

  it("stays open when the repo is activated again or another repo is opened and activated", async () => {
    // the state is per workspace, so a repo switch must not lose it
    const { result } = await openShop();
    await act(async () => result.current.open(repoAt(BLOG, [makeProject("site")])));
    act(() => result.current.activate(SHOP));
    expect(result.current.active?.diffPath).toBe("web/a.ts");
    expect(result.current.workspaces.find((w) => w.repo.root === BLOG)?.diffPath).toBeNull();
  });

  it("is not saved in the locations", async () => {
    const { result } = await openShop();
    expect(result.current.locations.every((l) => !("diffPath" in l))).toBe(true);
  });
});

describe("agent context screen", () => {
  const shop = (...paths: string[]) => withAgentFiles(repoAt(SHOP, [makeProject("web"), makeProject("api")]), ...paths);

  async function openContext(path: string) {
    mockRepos(shop("AGENTS.md", "CLAUDE.md"));
    const hook = await renderRestored([fullLocation(SHOP)], SHOP);
    act(() => hook.result.current.change(SHOP, { kind: "diff", path: "web/a.ts" }));
    act(() => hook.result.current.change(SHOP, { kind: "context", path }));
    return hook;
  }

  it("replaces the project, the module and the diff", async () => {
    const { result } = await openContext("CLAUDE.md");
    expect(result.current.active).toMatchObject({
      contextPath: "CLAUDE.md",
      projectId: null,
      moduleId: null,
      diffPath: null,
    });
  });

  it("closes on every navigation", async () => {
    const { result } = await openContext("CLAUDE.md");
    act(() => result.current.navigate(SHOP, "web"));
    expect(result.current.active?.contextPath).toBeNull();
    expect(result.current.locations[0].contextFile).toBeUndefined();
  });

  it("shows again when a diff over it closes", async () => {
    const { result } = await openContext("CLAUDE.md");
    act(() => result.current.change(SHOP, { kind: "diff", path: "web/a.ts" }));
    expect(result.current.active).toMatchObject({ contextPath: "CLAUDE.md", diffPath: "web/a.ts" });
    act(() => result.current.change(SHOP, { kind: "diff", path: null }));
    expect(result.current.active).toMatchObject({ contextPath: "CLAUDE.md", diffPath: null });
  });

  it("gives back the restored location unchanged", async () => {
    mockRepos(shop("AGENTS.md", "CLAUDE.md"));
    const saved: RepoLocation = { path: SHOP, contextFile: "CLAUDE.md" };
    const { result } = await renderRestored([saved], SHOP);
    expect(result.current.active?.contextPath).toBe("CLAUDE.md");
    expect(result.current.locations).toEqual([saved]);
  });

  // The screen shows the first file while the selected one is gone.
  it.each([
    { left: ["AGENTS.md", "GEMINI.md"], selected: "CLAUDE.md" },
    { left: [], selected: null }, // the repo screen
  ])("restores the selection $selected when the saved file is gone and $left remain", async ({ left, selected }) => {
    mockRepos(shop(...left));
    const { result } = await renderRestored([{ path: SHOP, contextFile: "CLAUDE.md" }], SHOP);
    expect(result.current.active).toMatchObject({ contextPath: selected, projectId: null });
  });

  it.each([
    { left: ["AGENTS.md", "CLAUDE.md"], selected: "CLAUDE.md" },
    { left: ["AGENTS.md"], selected: "CLAUDE.md" }, // an editor can replace the file: it is back at the next scan
    { left: [], selected: null },
  ])("has the selection $selected after a scan that finds $left, and keeps an open diff", async ({ left, selected }) => {
    const { result } = await openContext("CLAUDE.md");
    act(() => result.current.change(SHOP, { kind: "diff", path: "web/a.ts" }));
    mockRepos(shop(...left));
    await act(() => result.current.rescan(SHOP));
    expect(result.current.active).toMatchObject({ contextPath: selected, projectId: null, diffPath: "web/a.ts" });
  });

  it("stays closed for a session without a context file, also after a scan", async () => {
    mockRepos(shop("AGENTS.md"));
    const { result } = await renderRestored([fullLocation(SHOP)], SHOP);
    expect(result.current.active).toMatchObject({ contextPath: null, projectId: "web" });
    await act(() => result.current.rescan(SHOP));
    expect(result.current.active).toMatchObject({ contextPath: null, projectId: "web" });
  });
});

describe("file changes", () => {
  const changed = (path: string) => makeRepoChanged({ root: SHOP, paths: [path] });

  async function openTwo() {
    mockRepos(repoAt(SHOP, [makeProject("web")]), repoAt(BLOG, [makeProject("site")]));
    return renderOpened(repoAt(SHOP, [makeProject("web")]), repoAt(BLOG, [makeProject("site")]));
  }

  it("records a change in the workspace of its repo only", async () => {
    const { result } = await openTwo();

    act(() => result.current.fsChanged(changed("web/a.ts")));

    const [shop, blog] = result.current.workspaces;
    expect(shop.fs.touched).toEqual({ "web/a.ts": shop.fs.revision });
    expect(blog.fs.touched).toEqual({});
  });

  it("is not saved in the locations", async () => {
    const { result } = await openTwo();
    expect(result.current.locations.every((l) => !("fs" in l))).toBe(true);
  });

  it.each(["AGENTS.md", "docs/agents.md", "docs"])("marks the link to a file that changed in %s", async (path) => {
    const linkTarget = path === "docs" ? "docs/agents.md" : path;
    const link = makeAgentFile("CLAUDE.md", { linkTarget });
    const shop = { ...repoAt(SHOP, []), agentContext: [link, makeAgentFile("GEMINI.md")] };
    mockRepos(shop);
    const { result } = await renderOpened(shop);
    act(() => result.current.fsChanged(changed(path)));
    expect(result.current.active?.fs.touched).toEqual({ [path]: 1, "CLAUDE.md": 1 });
  });
});

describe("analysis scope", () => {
  const modules = (generatedAt: string): ModulesFile => makeModulesFile({ project: "web", generatedAt });

  async function renderChecked() {
    mockRepos(repoAt(SHOP, [makeProject("web"), makeProject("api")]));
    const hook = await renderRestored([{ path: SHOP }], SHOP);
    act(() => {
      const { setModules, change } = hook.result.current;
      for (const id of ["web", "api"]) {
        setModules(SHOP, id, modules("first"));
        change(SHOP, { kind: "checkedModules", projectId: id, moduleIds: new Set(["core"]) });
        change(SHOP, { kind: "checkedFiles", projectId: id, moduleId: "core", paths: new Set(["a.ts"]) });
      }
    });
    return hook;
  }

  it("clears the checks of a project with new modules, and nothing else", async () => {
    const { result } = await renderChecked();

    act(() => result.current.setModules(SHOP, "web", modules("second")));

    const [shop] = result.current.workspaces;
    expect(Object.keys(shop.checkedModules)).toEqual(["api"]);
    expect(Object.keys(shop.checkedFiles)).toEqual([moduleKey("api", "core")]);
  });

  it("keeps the checks when the same modules load again", async () => {
    const { result } = await renderChecked();

    act(() => result.current.setModules(SHOP, "web", modules("first")));

    expect(Object.keys(result.current.workspaces[0].checkedModules)).toEqual(["web", "api"]);
  });

  it("keeps the scope out of the session", async () => {
    const { result } = await renderChecked();

    expect(result.current.locations).toEqual([{ path: SHOP }]);
  });
});

describe("show", () => {
  const place = (change: Partial<RepoPlace>): RepoPlace => ({
    kind: "repo",
    root: SHOP,
    projectId: null,
    moduleId: null,
    contextPath: null,
    diffPath: null,
    ...change,
  });

  async function renderTwoRepos() {
    mockRepos(withAgentFiles(repoAt(SHOP, [makeProject("web"), makeProject("api")]), "AGENTS.md", "CLAUDE.md"), repoAt(BLOG, [makeProject("site")]));
    return renderRestored([{ path: SHOP }, { path: BLOG }], BLOG);
  }

  it("shows a module of another open repo and mounts its views", async () => {
    const { result } = await renderTwoRepos();

    act(() => result.current.show(place({ projectId: "web", moduleId: "checkout" })));

    expect(result.current.activeRoot).toBe(SHOP);
    expect(result.current.active).toMatchObject({
      projectId: "web",
      moduleId: "checkout",
      visitedProjects: ["web"],
      visitedModules: [{ projectId: "web", moduleId: "checkout" }],
    });
  });

  it("shows the agent context at its file, and the repo screen closes it", async () => {
    const { result } = await renderTwoRepos();

    act(() => result.current.show(place({ contextPath: "CLAUDE.md" })));
    expect(result.current.active).toMatchObject({ projectId: null, contextPath: "CLAUDE.md" });

    act(() => result.current.show(place({})));
    expect(result.current.active?.contextPath).toBeNull();
  });

  it("shows a diff over its module, and the module alone closes it", async () => {
    const { result } = await renderTwoRepos();
    const module = { projectId: "web", moduleId: "checkout" };

    act(() => result.current.show(place({ ...module, diffPath: "a.ts" })));
    expect(result.current.active).toMatchObject({ ...module, diffPath: "a.ts" });

    act(() => result.current.show(place(module)));
    expect(result.current.active).toMatchObject({ ...module, diffPath: null });
  });

  it("shows the start screen and keeps the repos open", async () => {
    const { result } = await renderTwoRepos();

    act(() => result.current.show(null));

    expect(result.current.activeRoot).toBeNull();
    expect(result.current.workspaces.map((w) => w.repo.root)).toEqual([SHOP, BLOG]);
  });

  it("changes nothing for a repo that is not open", async () => {
    const { result } = await renderTwoRepos();
    const before = result.current.workspaces;

    act(() => result.current.show(place({ root: MOVED })));

    expect(result.current.activeRoot).toBe(BLOG);
    expect(result.current.workspaces).toBe(before);
  });
});
