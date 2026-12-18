// Tests of the workspace session round trip in workspaces.ts: restore, open, relocate and close of repos.
// Sources: the comments and code of src/lib/workspaces.ts, the command names in src/api.ts.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useWorkspaces, moduleKey } from "@/lib/workspaces";
import { mockCommands } from "@/test/ipc";
import type { Project, Repo, RepoLocation } from "@/types";

const SHOP = "/repos/shop";
const BLOG = "/repos/blog";
const MOVED = "/moved/shop";

const project = (id: string, sample = false): Project => ({
  id,
  name: id,
  language: "typescript",
  languages: ["typescript"],
  role: "frontend",
  frameworks: [],
  root: id,
  files: [],
  sample,
});

const repoAt = (root: string, projects: Project[]): Repo => ({ root, name: root, projects, docs: [], branch: "main" });

// A location with every saved field set, so a lost field shows in the comparison.
const fullLocation = (path: string): RepoLocation => ({
  path,
  projectId: "web",
  moduleId: "checkout",
  tab: "flows",
  file: "src/checkout.ts",
  flow: "flow-1",
  overviewExpanded: true,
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

describe("workspace session round trip", () => {
  beforeEach(() => {
    mockRepos(repoAt(SHOP, [project("web"), project("api")]), repoAt(BLOG, [project("site")]));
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
    const { result } = renderHook(() => useWorkspaces());

    await act(async () => result.current.open(repoAt(BLOG, [project("site"), project("fixtures", true)])));

    expect(result.current.activeRoot).toBe(BLOG);
    expect(result.current.active?.projectId).toBe("site");
    expect(result.current.active?.moduleId).toBeNull();
  });

  it("gives back the restored locations of the opened repos unchanged", async () => {
    // the session saved after a restore must equal the session read, or every start loses state
    const locations = [fullLocation(SHOP), { path: BLOG, projectId: "site", overviewExpanded: false }];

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
    await act(async () => result.current.open(repoAt(MOVED, [project("web"), project("api")])));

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
