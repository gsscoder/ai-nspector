// Tests of the branch switch rules in BranchMenu.tsx: the block of a dirty worktree, the direct switch of a clean one,
// and the block while a task of the repo runs. Sources: the code of BranchMenu.tsx and src/api.ts.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BranchMenu from "@/components/BranchMenu";
import { runOperation } from "@/lib/operations";
import { deferred, mockCommands } from "@/test/ipc";
import type { GitState } from "@/types";

const REPO = "/repos/shop";

const gitWith = (total: number): GitState => ({
  branch: "develop",
  commit: "abc1234def",
  committedAt: null,
  changes: total === 0 ? { total, files: [] } : { total, files: [{ path: "a.ts", status: "modified" }] },
});

function renderMenu(git: GitState) {
  const onSwitch = vi.fn();
  render(<BranchMenu repoRoot={REPO} git={git} switching={false} onSwitch={onSwitch} />);
  return { onSwitch };
}

// A full pointer press, as Base UI opens its popups on the pointer events.
function press(element: HTMLElement) {
  fireEvent.pointerDown(element);
  fireEvent.mouseDown(element);
  fireEvent.pointerUp(element);
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

async function openMenu() {
  press(screen.getByRole("combobox", { name: /^Branch / }));
  await screen.findByText("Local");
}

describe("branch menu", () => {
  beforeEach(() => {
    mockCommands({ list_branches: () => ({ local: ["develop", "main"], remote: ["origin/feature"] }) });
  });

  it("lists every branch but disables it, and tells why, when the worktree has uncommitted changes", async () => {
    // git switches a branch only on a clean worktree; the list stays readable to show where the repo could go
    const { onSwitch } = renderMenu(gitWith(3));
    await openMenu();

    expect(screen.getByText("Commit or discard 3 changed files before switching branches.")).toBeTruthy();
    for (const name of ["develop", "main", "origin/feature"]) {
      expect(screen.getByRole("option", { name }).getAttribute("aria-disabled")).toBe("true");
    }
    press(screen.getByRole("option", { name: "main" }));
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("counts a single changed file in the singular", async () => {
    // one file is the common case of a half-finished edit
    renderMenu(gitWith(1));
    await openMenu();

    expect(screen.getByText("Commit or discard 1 changed file before switching branches.")).toBeTruthy();
  });

  it("switches at once, without a question, when the worktree is clean", async () => {
    // nothing is at risk, so a confirmation would only be noise
    const { onSwitch } = renderMenu(gitWith(0));
    await openMenu();

    press(screen.getByRole("option", { name: "origin/feature" }));

    expect(onSwitch).toHaveBeenCalledWith("remote", "origin/feature");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("does nothing when the user picks the current branch", async () => {
    // a switch to the branch that is checked out would only refresh the state
    const { onSwitch } = renderMenu(gitWith(0));
    await openMenu();

    press(screen.getByRole("option", { name: "develop" }));

    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("disables the branches and tells why while a task of the repo runs", async () => {
    // a switch under a running analysis would mix the source of two branches
    const answer = deferred<string>();
    void runOperation({ title: "Analysis", repoRoot: REPO, repoName: "shop", key: "analysis" }, () => answer.promise);
    const { onSwitch } = renderMenu(gitWith(0));
    await openMenu();

    expect(screen.getByText(/A task of this repo is running/)).toBeTruthy();
    expect(screen.getByRole("option", { name: "main" }).getAttribute("aria-disabled")).toBe("true");
    press(screen.getByRole("option", { name: "main" }));
    expect(onSwitch).not.toHaveBeenCalled();
    await act(async () => answer.resolve("done"));
  });

  it("shows the short commit of a detached HEAD and no change count for a clean worktree", () => {
    // a detached HEAD has no branch name; the commit names it
    renderMenu({ branch: null, commit: "abc1234def", committedAt: null, changes: { total: 0, files: [] } });

    expect(screen.getByRole("combobox", { name: /^Branch / }).textContent).toContain("abc1234");
    expect(screen.queryByText(/●/)).toBeNull();
  });
});
