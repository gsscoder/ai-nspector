// Tests of the display order of the repo sidebar in RepoSidebar.tsx (the `categories`, `rows` and `topLevel` sorts).
// Sources: the comment "without positions, the categories come first, each group sorted by name" and the sort code.
// Also the click on a repo row, the question before a repo is removed, and the drop of a folder from the OS.
// Also the branch line of a row: its data, its click and drag, and the branch switch of the active repo.
// On mount the sidebar calls list_repos, get_settings and, per closed repo, repo_head; all are mocked.
import { emit } from "@tauri-apps/api/event";
import { mockWindows } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import RepoSidebar from "@/components/RepoSidebar";
import { ALL_CONFIRMATIONS, ConfirmationsContext } from "@/lib/confirmations";
import { stubResizeObserver, unmountBeforeMocksClear } from "@/test/dom";
import { makeSettingsView } from "@/test/fixtures";
import { callsOf, deferred, mockCommands, queued, type CommandHandler } from "@/test/ipc";
import type { Branches, Category, GitState, RepoEntry, RepoHead, ReposView } from "@/types";

const entry = (path: string, extra: Partial<RepoEntry> = {}): RepoEntry => ({ path, missing: false, ...extra });
const group = (id: number, name: string, extra: Partial<Category> = {}): Category => ({
  id,
  name,
  collapsed: false,
  ...extra,
});

// The repo row button has the repo path as its title; the category header button is named by its name.
const repoRow = (path: string) => screen.getByTitle(path);
const categoryRow = (name: string) => screen.getByRole("button", { name });

// Fails unless each element comes before the next one in the document.
function expectDocumentOrder(rows: HTMLElement[]) {
  const following = rows.slice(1).map((row, i) => Boolean(rows[i].compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING));
  expect(following).toEqual(rows.slice(1).map(() => true));
}

async function renderSidebar(
  view: ReposView,
  removeRepo = true,
  props: Partial<ComponentProps<typeof RepoSidebar>> = {},
  handlers: Partial<Record<string, CommandHandler>> = {},
) {
  mockWindows("main");
  const calls = mockCommands(
    {
      list_repos: () => view,
      get_settings: () => makeSettingsView(),
      repo_head: () => null,
      remove_repo: () => null,
      update_repo: () => null,
      set_repo_category: () => null,
      open_repo: () => ({ root: "/r/one" }),
      "plugin:dialog|open": () => "/r/moved",
      relocate_repo: () => entry("/r/moved"),
      ...handlers,
    },
    { shouldMockEvents: true },
  );
  const sidebar = (changed: Partial<ComponentProps<typeof RepoSidebar>> = {}) => (
    <ConfirmationsContext.Provider
      value={{ confirmations: { ...ALL_CONFIRMATIONS, removeRepo }, setConfirmation: () => {} }}
    >
      <RepoSidebar
        activeRoot={undefined}
        isOpen={() => false}
        gitOf={() => undefined}
        switching={false}
        onOpen={() => {}}
        onActivate={() => {}}
        onFocusActive={() => {}}
        onClose={() => {}}
        onRelocated={() => {}}
        onSwitch={() => {}}
        {...props}
        {...changed}
      />
    </ConfirmationsContext.Provider>
  );
  const { rerender } = render(sidebar());
  await waitFor(() => expect(screen.queryByText("No repositories yet")).toBeNull());
  // lets the drag listeners subscribe, one after the other
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return Object.assign(calls, { update: (changed: Partial<ComponentProps<typeof RepoSidebar>>) => rerender(sidebar(changed)) });
}

// the sidebar uses it for the scroll buttons, the repo menu for its place
beforeEach(stubResizeObserver);
unmountBeforeMocksClear();

describe("click on a repo row", () => {
  async function clickRow(row: RepoEntry, state: { activeRoot?: string; open?: boolean }) {
    const spies = { onOpen: vi.fn(), onActivate: vi.fn(), onFocusActive: vi.fn(), onRelocated: vi.fn() };
    await renderSidebar({ categories: [], repos: [row] }, true, {
      ...spies,
      activeRoot: state.activeRoot,
      isOpen: () => state.open ?? false,
    });
    await act(async () => fireEvent.click(screen.getByTitle(/\/r\/one$/)));
    return Object.entries(spies).flatMap(([name, spy]) => spy.mock.calls.map((args) => [name, ...args]));
  }

  it("goes to the project list of the active repo", async () => {
    expect(await clickRow(entry("/r/one"), { activeRoot: "/r/one", open: true })).toEqual([["onFocusActive"]]);
  });

  it("activates an open repo", async () => {
    expect(await clickRow(entry("/r/one"), { open: true })).toEqual([["onActivate", "/r/one"]]);
  });

  it("opens a closed repo", async () => {
    expect(await clickRow(entry("/r/one"), {})).toEqual([["onOpen", { root: "/r/one" }]]);
  });

  it("locates a missing repo, also when it is active", async () => {
    const located = await clickRow(entry("/r/one", { missing: true }), { activeRoot: "/r/one", open: true });
    expect(located).toEqual([["onRelocated", "/r/one", entry("/r/moved")]]);
  });
});

describe("remove a repo", () => {
  const view = { categories: [], repos: [entry("/r/one")] };
  const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));

  it("asks first", async () => {
    const calls = await renderSidebar(view);
    await click("Repository options");
    await click("Remove repository");
    screen.getByRole("dialog", { name: "Remove repository?" });
    expect(callsOf(calls, "remove_repo")).toHaveLength(0);
    await click("Remove");
    expect(callsOf(calls, "remove_repo")).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Remove repository?" })).toBeNull();
  });

  it("removes it at once when the user turned the question off", async () => {
    const calls = await renderSidebar(view, false);
    await click("Repository options");
    await click("Remove repository");
    expect(callsOf(calls, "remove_repo")).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Remove repository?" })).toBeNull();
  });

  describe("with a pending edit", () => {
    const viewWithCategory = { categories: [group(1, "Work")], repos: [entry("/r/one")] };
    const pickCategory = () => fireEvent.change(screen.getByRole("combobox", { name: "Category" }), { target: { value: "1" } });

    it("drops the edit when the user turned the question off", async () => {
      // a save would race with the removal and fail on a repo that is gone
      const calls = await renderSidebar(viewWithCategory, false);
      await click("Repository options");
      pickCategory();
      await click("Remove repository");
      expect(callsOf(calls, "remove_repo")).toHaveLength(1);
      expect(callsOf(calls, "update_repo")).toHaveLength(0);
      expect(callsOf(calls, "set_repo_category")).toHaveLength(0);
    });

    it("saves the edit before it asks", async () => {
      // the user can cancel the removal and must not lose the edit
      const calls = await renderSidebar(viewWithCategory);
      await click("Repository options");
      pickCategory();
      await click("Remove repository");
      screen.getByRole("dialog", { name: "Remove repository?" });
      expect(callsOf(calls, "update_repo")).toHaveLength(1);
      expect(callsOf(calls, "set_repo_category")).toHaveLength(1);
      expect(callsOf(calls, "remove_repo")).toHaveLength(0);
    });
  });
});

describe("drop a folder from the OS", () => {
  const INSIDE = { x: 100, y: 40 };
  const OUTSIDE = { x: 600, y: 40 };
  const elementFromPoint = vi.fn((x: number, _y: number): Element => (x < 240 ? repoRow("/r/one") : document.body));

  // jsdom has no layout and no elementFromPoint: the sidebar is the area left of x = 240
  beforeEach(() => {
    elementFromPoint.mockClear();
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: elementFromPoint });
  });
  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  async function startDrop(openRepo: CommandHandler = () => ({ root: "/r/new" })) {
    const onOpen = vi.fn();
    const calls = await renderSidebar({ categories: [], repos: [entry("/r/one")] }, true, { onOpen }, { open_repo: openRepo });
    return { onOpen, opened: () => callsOf(calls, "open_repo").map((c) => c.args) };
  }
  const drag = (type: "enter" | "over" | "drop" | "leave", position = INSIDE, paths = ["/r/new"]) =>
    act(() => emit(`tauri://drag-${type}`, { paths, position }));
  const highlight = () => screen.queryByTestId("folder-drop");

  it("opens one folder", async () => {
    const { onOpen, opened } = await startDrop();
    await drag("drop");
    expect(opened()).toEqual([{ path: "/r/new" }]);
    expect(onOpen.mock.calls).toEqual([[{ root: "/r/new" }]]);
  });

  it("ignores a drop outside the sidebar", async () => {
    const { onOpen, opened } = await startDrop();
    await drag("drop", OUTSIDE);
    expect(elementFromPoint).toHaveBeenCalledWith(OUTSIDE.x, OUTSIDE.y);
    expect(opened()).toEqual([]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("refuses two folders", async () => {
    const { opened } = await startDrop();
    await drag("drop", INSIDE, ["/r/new", "/r/other"]);
    screen.getByText("Drop one folder at a time.");
    expect(opened()).toEqual([]);
  });

  it("shows the error of the backend for a file", async () => {
    const { onOpen } = await startDrop(() => Promise.reject("/r/new is not a directory"));
    await drag("drop");
    screen.getByText(/\/r\/new is not a directory/);
    expect(onOpen).not.toHaveBeenCalled();
  });

  // Tauri sends physical pixels on Windows and logical pixels on Linux
  it.each([
    { os: "Windows", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", point: [150, 20], openCount: 1 },
    { os: "Linux", userAgent: "Mozilla/5.0 (X11; Linux x86_64)", point: [300, 40], openCount: 0 },
  ])("finds the drop position on a scaled $os display", async ({ userAgent, point, openCount }) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
    vi.stubGlobal("devicePixelRatio", 2);
    const { opened } = await startDrop();
    await drag("drop", { x: 300, y: 40 });
    expect(elementFromPoint).toHaveBeenLastCalledWith(...point);
    expect(opened()).toHaveLength(openCount);
  });

  it("highlights the sidebar only while the drag is over it", async () => {
    await startDrop();
    expect(highlight()).toBeNull();
    await drag("enter");
    expect(highlight()).not.toBeNull();
    await drag("leave");
    expect(highlight()).toBeNull();
    await drag("over");
    expect(highlight()).not.toBeNull();
    await drag("over", OUTSIDE);
    expect(highlight()).toBeNull();
    await drag("enter");
    expect(highlight()).not.toBeNull();
    await drag("drop");
    expect(highlight()).toBeNull();
  });
});

describe("name a new category", () => {
  const unnamed = group(1, "Unnamed 1");

  // Moves the only repo into a new category through its menu.
  async function createCategory(nameCategory: CommandHandler) {
    let view: ReposView = { categories: [], repos: [entry("/r/one")] };
    await renderSidebar(view, true, {}, {
      list_repos: () => view,
      create_category: () => {
        view = { categories: [unnamed], repos: [entry("/r/one", { category: 1 })] };
        return unnamed;
      },
      name_category: nameCategory,
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Repository options" })));
    fireEvent.change(screen.getByRole("combobox", { name: "Category" }), { target: { value: "new" } });
    await act(async () => fireEvent.keyDown(screen.getByRole("textbox", { name: "Repository name" }), { key: "Enter" }));
  }

  const spinner = () => screen.queryByRole("status", { name: "Naming category" });

  it("opens the name editor when there is no AI name", async () => {
    await createCategory(() => null);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Category name" }).value).toBe("Unnamed 1");
  });

  it("stops the spinner when the naming fails", async () => {
    const naming = deferred<string>();
    await createCategory(() => naming.promise);
    expect(spinner()).not.toBeNull();
    await act(async () => naming.reject("model not reachable"));
    expect(spinner()).toBeNull();
    screen.getByText("model not reachable");
  });
});

describe("rename a category", () => {
  const view = { categories: [group(1, "Work")], repos: [entry("/r/one", { category: 1 })] };

  async function edit() {
    const calls = await renderSidebar(view, true, {}, { rename_category: () => null });
    fireEvent.click(screen.getByRole("button", { name: "Rename category" }));
    const input = screen.getByRole("textbox", { name: "Category name" });
    return { input, renames: () => callsOf(calls, "rename_category").map((c) => c.args) };
  }

  // One act for both events: the browser can blur the editor before React removes it.
  const press = (input: HTMLElement, key: string) =>
    act(async () => {
      fireEvent.keyDown(input, { key });
      fireEvent.blur(input);
    });

  it.each([
    { name: "a blank name", text: "   ", key: "Enter" },
    { name: "an unchanged name", text: " Work ", key: "Enter" },
    { name: "Escape", text: "Jobs", key: "Escape" },
  ])("does not rename for $name", async ({ text, key }) => {
    const { input, renames } = await edit();
    fireEvent.change(input, { target: { value: text } });
    await press(input, key);
    expect(renames()).toEqual([]);
    expect(screen.queryByRole("textbox", { name: "Category name" })).toBeNull();
  });

  it("saves once for Enter and the blur after it", async () => {
    const { input, renames } = await edit();
    fireEvent.change(input, { target: { value: " Jobs " } });
    await press(input, "Enter");
    expect(renames()).toEqual([{ id: 1, name: "Jobs" }]);
  });

  it.each([true, false])("keeps collapsed=%s on a double-click", async (collapsed) => {
    // both clicks of the series toggle, so the double-click must restore the state
    let current: ReposView = { categories: [group(1, "Work", { collapsed })], repos: view.repos };
    const saved: unknown[] = [];
    await renderSidebar(current, true, {}, {
      list_repos: () => current,
      set_category_collapsed: (args) => {
        saved.push(args);
        const next = saved.length === 1 ? !collapsed : collapsed;
        current = { ...current, categories: [group(1, "Work", { collapsed: next })] };
        return null;
      },
    });
    const header = () => categoryRow("Work");
    await act(async () => fireEvent.click(header(), { detail: 1 }));
    expect(header().getAttribute("aria-expanded")).toBe(String(collapsed));
    await act(async () => fireEvent.click(header(), { detail: 2 }));
    await act(async () => fireEvent.doubleClick(header()));
    expect(saved[saved.length - 1]).toEqual({ id: 1, collapsed });
    screen.getByRole("textbox", { name: "Category name" });
  });
});

describe("sidebar display order", () => {
  it("shows categories by name then id, then top-level repos by numeric name then path, without positions", async () => {
    // a stable default order lets the user find a repo before any drag
    await renderSidebar({
      categories: [group(1, "Beta"), group(3, "alpha"), group(2, "Alpha")],
      repos: [entry("/r/repo10"), entry("/r/b/same"), entry("/r/repo2"), entry("/r/a/same")],
    });

    expectDocumentOrder([
      categoryRow("Alpha"),
      categoryRow("alpha"),
      categoryRow("Beta"),
      repoRow("/r/repo2"),
      repoRow("/r/repo10"),
      repoRow("/r/a/same"),
      repoRow("/r/b/same"),
    ]);
  });

  it("puts rows with a position before rows without one", async () => {
    // a dragged row keeps the place the user chose
    await renderSidebar({
      categories: [group(1, "Alpha"), group(2, "Beta", { position: 1 })],
      repos: [entry("/r/aaa"), entry("/r/zeta", { position: 0 })],
    });

    expectDocumentOrder([repoRow("/r/zeta"), categoryRow("Beta"), categoryRow("Alpha"), repoRow("/r/aaa")]);
  });

  it("sorts the members of a category by name", async () => {
    // members follow the same name order as top-level repos
    await renderSidebar({
      categories: [group(1, "Work")],
      repos: [entry("/m/Zed", { category: 1 }), entry("/m/apple", { category: 1 }), entry("/m/x", { category: 1, name: "Mango" })],
    });

    expectDocumentOrder([categoryRow("Work"), repoRow("/m/apple"), repoRow("/m/x"), repoRow("/m/Zed")]);
  });
});

describe("sidebar width", () => {
  // Rust takes an integer, so a fraction fails the save
  it("rounds a fractional width, and saves an integer", async () => {
    const calls = await renderSidebar({ categories: [], repos: [entry("/r/one")] }, true, {}, {
      get_settings: () => makeSettingsView({ sidebarWidth: 300.6 }),
      save_sidebar_width: () => null,
    });
    const separator = screen.getByRole("separator", { name: "Resize sidebar" });
    await waitFor(() => expect(separator.getAttribute("aria-valuenow")).toBe("301"));

    fireEvent.keyDown(separator, { key: "ArrowRight" });
    await act(async () => fireEvent.keyUp(separator, { key: "ArrowRight" }));

    expect(callsOf(calls, "save_sidebar_width").map((c) => c.args)).toEqual([{ width: 317 }]);
  });
});

describe("branch line of a repo row", () => {
  const ONE = "/r/one";
  const TWO_HOURS_S = 2 * 60 * 60;
  const committedAt = () => Math.floor(Date.now() / 1000) - TWO_HOURS_S;
  const headOf = (extra: Partial<RepoHead> = {}): RepoHead => ({ branch: "main", commit: "abc1234def", committedAt: committedAt(), ...extra });
  const gitOf = (total: number, extra: Partial<RepoHead> = {}): GitState => ({
    ...headOf(extra),
    changes: { total, files: [] },
  });
  const view = (extra: Partial<RepoEntry> = {}): ReposView => ({ categories: [], repos: [entry(ONE, extra)] });
  const open = (git: GitState | null | undefined) => ({ isOpen: () => true, gitOf: () => git });
  const active = (git: GitState | null | undefined) => ({ ...open(git), activeRoot: ONE });
  const branchTrigger = () => screen.getByRole("combobox", { name: /^Branch / });
  // A full pointer press, as Base UI opens its popups on the pointer events.
  // Base UI also opens one frame after the mouse down: wait for it, or it opens the popup again after a fast close.
  const press = (element: HTMLElement) =>
    act(async () => {
      fireEvent.pointerDown(element);
      fireEvent.mouseDown(element);
      fireEvent.pointerUp(element);
      fireEvent.mouseUp(element);
      fireEvent.click(element);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

  it("shows the loaded branch and age of a closed repo, and opens the repo on a click", async () => {
    const onOpen = vi.fn();
    await renderSidebar(view(), true, { onOpen }, { repo_head: () => headOf() });
    expect(repoRow(ONE).contains(screen.getByText("2h"))).toBe(true);
    await act(async () => fireEvent.click(screen.getByText("main")));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("keeps the repo name as the accessible name of the row", async () => {
    await renderSidebar(view(), true, {}, { repo_head: () => headOf() });
    const row = screen.getByRole("button", { name: "one" });
    expect(document.getElementById(row.getAttribute("aria-describedby") ?? "")?.textContent).toBe("main2h");
  });

  it("shows the change count of an open repo, without a branch menu", async () => {
    const calls = await renderSidebar(view(), true, open(gitOf(3)));
    expect(repoRow(ONE).textContent).toContain("3 changed");
    expect(screen.queryByRole("combobox", { name: /^Branch / })).toBeNull();
    expect(callsOf(calls, "repo_head")).toHaveLength(0);
  });

  it("shows no count for a clean repo and no age before the first commit", async () => {
    await renderSidebar(view(), true, open(gitOf(0, { commit: null, committedAt: null })));
    expect(repoRow(ONE).textContent).toBe("onemain");
  });

  it("keeps one line for a missing repo, and does not read its branch", async () => {
    const calls = await renderSidebar(view({ missing: true }), true, active(gitOf(3)));
    expect(screen.getByTitle(`Folder not found: ${ONE}`).closest("li")?.textContent).toBe("one");
    expect(callsOf(calls, "repo_head")).toHaveLength(0);
  });

  it.each([
    { name: "a closed repo without git", props: {} },
    { name: "an open repo without git", props: open(null) },
    { name: "an active repo that still loads", props: active(undefined) },
  ])("keeps one line for $name", async ({ props }) => {
    await renderSidebar(view(), true, props);
    expect(repoRow(ONE).closest("li")?.textContent).toBe("one");
  });

  it("switches the branch from the active row, and the menu does not click the row", async () => {
    const onSwitch = vi.fn();
    const onFocusActive = vi.fn();
    await renderSidebar(view(), true, { ...active(gitOf(0)), onSwitch, onFocusActive }, {
      list_branches: () => ({ local: ["main", "develop"], remote: [] }),
    });
    await press(branchTrigger());
    await press(screen.getByRole("option", { name: "develop" }));
    expect(onSwitch).toHaveBeenCalledExactlyOnceWith("local", "develop");
    expect(onFocusActive).not.toHaveBeenCalled();
  });

  it("clicks the active row from its line outside the branch menu", async () => {
    const onFocusActive = vi.fn();
    await renderSidebar(view(), true, { ...active(gitOf(0)), onFocusActive });
    fireEvent.click(screen.getByText("2h"));
    expect(onFocusActive).toHaveBeenCalledTimes(1);
  });

  it("starts a drag from the line of the active row, but not from its branch menu", async () => {
    // jsdom has no pointer capture and no elementFromPoint
    const capture = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: capture });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
    try {
      await renderSidebar(view(), true, active(gitOf(0)));
      const isDragged = () => repoRow(ONE).closest("li")?.classList.contains("opacity-50");
      const dragFrom = (element: HTMLElement) => {
        fireEvent.pointerDown(element, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
        fireEvent.pointerMove(element, { pointerId: 1, clientX: 20, clientY: 20 });
      };
      dragFrom(branchTrigger());
      expect(isDragged()).toBe(false);
      const age = screen.getByText("2h");
      dragFrom(age);
      expect(isDragged()).toBe(true);
      fireEvent.lostPointerCapture(age);
      expect(isDragged()).toBe(false);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("does not list the branches of the previous repo after a repo switch", async () => {
    // a pick from a stale list would switch the new repo to a branch of the old one
    const first = deferred<Branches>();
    const second = deferred<Branches>();
    const repos = { categories: [], repos: [entry("/shop"), entry("/blog")] };
    const { update } = await renderSidebar(repos, true, { ...open(gitOf(0)), activeRoot: "/shop" }, {
      list_branches: queued([first, second]),
    });
    await press(branchTrigger());
    await act(async () => first.resolve({ local: ["shop-only"], remote: [] }));
    screen.getByRole("option", { name: "shop-only" });
    await act(async () => fireEvent.keyDown(screen.getByRole("combobox", { name: "Search branches" }), { key: "Escape" }));

    await act(async () => update({ activeRoot: "/blog" }));
    await press(branchTrigger());

    // the answer for the new repo is still pending
    screen.getByText("Loading branches…");
    expect(screen.queryByRole("option", { name: "shop-only" })).toBeNull();
  });
});
