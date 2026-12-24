// Tests of the display order of the repo sidebar in RepoSidebar.tsx (the `categories`, `rows` and `topLevel` sorts).
// Sources: the comment "without positions, the categories come first, each group sorted by name" and the sort code.
// Also the click on a repo row and the question before a repo is removed.
// On mount the sidebar calls list_repos and get_settings only; both are mocked.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import RepoSidebar from "@/components/RepoSidebar";
import { ALL_CONFIRMATIONS, ConfirmationsContext } from "@/lib/confirmations";
import { callsOf, mockCommands } from "@/test/ipc";
import type { Category, RepoEntry, ReposView } from "@/types";

const settings = { roles: { core: null, helper: null }, configs: [], general: { aiCategoryNames: false }, confirmations: ALL_CONFIRMATIONS };

const entry = (path: string, extra: Partial<RepoEntry> = {}): RepoEntry => ({ path, missing: false, ...extra });
const group = (id: number, name: string, extra: Partial<Category> = {}): Category => ({
  id,
  name,
  collapsed: false,
  ...extra,
});

// The repo row button has the repo path as its title; the category header button is named by its name and member count.
const repoRow = (path: string) => screen.getByTitle(path);
const categoryRow = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}\\s?\\d+$`) });

// Fails unless each element comes before the next one in the document.
function expectDocumentOrder(rows: HTMLElement[]) {
  const following = rows.slice(1).map((row, i) => Boolean(rows[i].compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING));
  expect(following).toEqual(rows.slice(1).map(() => true));
}

async function renderSidebar(view: ReposView, removeRepo = true, props: Partial<ComponentProps<typeof RepoSidebar>> = {}) {
  const calls = mockCommands({
    list_repos: () => view,
    get_settings: () => settings,
    remove_repo: () => null,
    update_repo: () => null,
    set_repo_category: () => null,
    open_repo: () => ({ root: "/r/one" }),
    "plugin:dialog|open": () => "/r/moved",
    relocate_repo: () => entry("/r/moved"),
  });
  render(
    <ConfirmationsContext.Provider
      value={{ confirmations: { ...ALL_CONFIRMATIONS, removeRepo }, setConfirmation: () => {} }}
    >
      <RepoSidebar
        activeRoot={undefined}
        isOpen={() => false}
        onOpen={() => {}}
        onActivate={() => {}}
        onFocusActive={() => {}}
        onClose={() => {}}
        onRelocated={() => {}}
        footer={null}
        {...props}
      />
    </ConfirmationsContext.Provider>,
  );
  await waitFor(() => expect(screen.queryByText("No repositories yet")).toBeNull());
  return calls;
}

beforeEach(() => {
  // jsdom has no ResizeObserver; the sidebar uses it for the scroll buttons, the repo menu for its place
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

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
