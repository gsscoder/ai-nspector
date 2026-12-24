// Tests of the display order of the repo sidebar in RepoSidebar.tsx (the `categories`, `rows` and `topLevel` sorts).
// Sources: the comment "without positions, the categories come first, each group sorted by name" and the sort code.
// On mount the sidebar calls list_repos and get_settings only; both are mocked.
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RepoSidebar from "@/components/RepoSidebar";
import { mockCommands } from "@/test/ipc";
import type { Category, RepoEntry, ReposView } from "@/types";

const settings = { roles: { core: null, helper: null }, configs: [], general: { aiCategoryNames: false, confirmAnalysisRuns: true } };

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

async function renderSidebar(view: ReposView) {
  mockCommands({ list_repos: () => view, get_settings: () => settings });
  render(
    <RepoSidebar
      activeRoot={undefined}
      isOpen={() => false}
      onOpen={() => {}}
      onActivate={() => {}}
      onFocusActive={() => {}}
      onClose={() => {}}
      onRelocated={() => {}}
    />,
  );
  await waitFor(() => expect(screen.queryByText("No repositories yet")).toBeNull());
}

describe("sidebar display order", () => {
  beforeEach(() => {
    // jsdom has no ResizeObserver; the sidebar uses it only for the scroll buttons
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  });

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
