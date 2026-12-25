// Tests of the back and forward history in navigation.ts: what makes a step, what is skipped, and the shortcuts.
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createElement, useState } from "react";
import { describe, expect, it } from "vitest";
import Toasts from "@/components/Toasts";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { EMPTY_FS } from "@/lib/fsChanges";
import { findStep, placeExists, record, sameScreen, useNavigation, type History, type Place } from "@/lib/navigation";
import { toastManager } from "@/lib/toasts";
import type { RepoPlace, Workspace } from "@/lib/workspaces";
import type { GitState, ModulesFile, Project } from "@/types";

const START: Place = { kind: "start" };
const SETTINGS: Place = { kind: "settings" };

const at = (change: Partial<RepoPlace> = {}): RepoPlace => ({
  kind: "repo",
  root: "/shop",
  projectId: null,
  moduleId: null,
  contextPath: null,
  diffPath: null,
  ...change,
});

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

const modulesOf = (...ids: string[]): ModulesFile => ({
  project: "web",
  cacheKey: "k",
  model: "m",
  generatedAt: "2026-12-18T00:00:00Z",
  outdated: false,
  modules: ids.map((id) => ({ id, name: id, purpose: "", files: [] })),
});

const gitWith = (path: string): GitState => ({
  branch: "main",
  commit: null,
  changes: { total: 1, files: [{ path, status: "modified" }] },
});

const workspace = (change: Partial<Workspace> = {}): Workspace => ({
  repo: {
    root: "/shop",
    name: "shop",
    commit: null,
    docs: [],
    agentContext: [],
    projects: [project("web"), project("demo", true)],
  },
  git: undefined,
  overviewState: undefined,
  overviewNoticeDismissed: false,
  projectId: null,
  moduleId: null,
  modules: {},
  visitedProjects: [],
  visitedModules: [],
  tabs: {},
  files: {},
  flows: {},
  checkedModules: {},
  checkedFiles: {},
  selectedAnalyses: {},
  diffPath: null,
  contextPath: null,
  fs: EMPTY_FS,
  ...change,
});

const all = () => true;
const without = (gone: Place) => (place: Place) => !sameScreen(place, gone);
const historyOf = (entries: Place[], index = entries.length - 1): History => ({ entries, index });

describe("record", () => {
  it("adds a new screen and drops the forward entries", () => {
    const history = historyOf([START, at(), SETTINGS], 1);
    expect(record(history, at({ projectId: "web" }), all)).toEqual(historyOf([START, at(), at({ projectId: "web" })]));
  });

  it("keeps the last shown file of a screen without a new step", () => {
    const history = historyOf([at(), at({ diffPath: "a.ts" }), SETTINGS], 1);
    expect(record(history, at({ diffPath: "b.ts" }), all)).toEqual(
      historyOf([at(), at({ diffPath: "b.ts" }), SETTINGS], 1),
    );
  });

  it("returns the same history when nothing changed", () => {
    const history = historyOf([at({ contextPath: "AGENTS.md" })]);
    expect(record(history, at({ contextPath: "AGENTS.md" }), all)).toBe(history);
  });

  it("replaces an entry that is gone and keeps the forward entries", () => {
    // RepoScreen redirects a module that is gone to its project; a new entry would trap the user there
    const gone = at({ projectId: "web", moduleId: "old" });
    const history = historyOf([START, gone, SETTINGS], 1);
    expect(record(history, at({ projectId: "web" }), without(gone))).toEqual(
      historyOf([START, at({ projectId: "web" }), SETTINGS], 1),
    );
  });
});

describe("findStep", () => {
  it("finds the neighbours, and nothing past the ends", () => {
    const entries = [START, at(), SETTINGS];
    expect(findStep(historyOf(entries, 1), "back", all)).toBe(0);
    expect(findStep(historyOf(entries, 1), "forward", all)).toBe(2);
    expect(findStep(historyOf(entries, 0), "back", all)).toBeUndefined();
    expect(findStep(historyOf(entries, 2), "forward", all)).toBeUndefined();
  });

  it("skips entries that are gone, then entries equal to the current screen", () => {
    const gone = at({ root: "/blog" });
    expect(findStep(historyOf([START, at(), gone, at()]), "back", without(gone))).toBe(0);
    expect(findStep(historyOf([at(), gone, at(), SETTINGS], 0), "forward", without(gone))).toBe(3);
    expect(findStep(historyOf([at(), gone, at()]), "back", without(gone))).toBeUndefined();
  });
});

describe("placeExists", () => {
  it("needs the repo to be open", () => {
    expect(placeExists(at(), [workspace()])).toBe(true);
    expect(placeExists(at(), [])).toBe(false);
    expect(placeExists(START, [])).toBe(true);
    expect(placeExists(SETTINGS, [])).toBe(true);
  });

  it("needs a project that can be opened", () => {
    expect(placeExists(at({ projectId: "web" }), [workspace()])).toBe(true);
    expect(placeExists(at({ projectId: "demo" }), [workspace()])).toBe(false);
    expect(placeExists(at({ projectId: "gone" }), [workspace()])).toBe(false);
  });

  it("needs the module once the modules are loaded", () => {
    const place = at({ projectId: "web", moduleId: "cart" });
    expect(placeExists(place, [workspace()])).toBe(true);
    expect(placeExists(place, [workspace({ modules: { web: modulesOf("cart") } })])).toBe(true);
    expect(placeExists(place, [workspace({ modules: { web: modulesOf("other") } })])).toBe(false);
    expect(placeExists(place, [workspace({ modules: { web: null } })])).toBe(false);
  });

  it("needs a change for the diff once git is loaded", () => {
    const place = at({ diffPath: "a.ts" });
    expect(placeExists(place, [workspace()])).toBe(true);
    expect(placeExists(place, [workspace({ git: gitWith("a.ts") })])).toBe(true);
    expect(placeExists(place, [workspace({ git: gitWith("b.ts") })])).toBe(false);
  });

  it("needs agent files for the agent context", () => {
    expect(placeExists(at({ contextPath: "AGENTS.md" }), [workspace()])).toBe(false);
  });
});

describe("useNavigation", () => {
  const WORKSPACES = [workspace()];

  function start(enabled = true) {
    return renderHook(
      (props: { enabled: boolean }) => {
        const [place, goTo] = useState<Place>(START);
        return { place, goTo, ...useNavigation({ place, workspaces: WORKSPACES, enabled: props.enabled, goTo }) };
      },
      { initialProps: { enabled } },
    );
  }

  it("goes back and forward over the recorded screens", () => {
    const { result } = start();
    expect(result.current.back).toBeUndefined();
    expect(result.current.forward).toBeUndefined();
    act(() => result.current.goTo(at()));
    act(() => result.current.goTo(SETTINGS));
    act(() => result.current.back?.());
    expect(result.current.place).toEqual(at());
    act(() => result.current.forward?.());
    expect(result.current.place).toEqual(SETTINGS);
    expect(result.current.forward).toBeUndefined();
  });

  it("starts at the screen that shows when it is enabled", () => {
    const { result, rerender } = start(false);
    act(() => result.current.goTo(at()));
    rerender({ enabled: true });
    expect(result.current.back).toBeUndefined();
  });

  it("steps with Alt and the arrow keys and with the mouse buttons", () => {
    const { result } = start();
    act(() => result.current.goTo(at()));
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(result.current.place).toEqual(at());
    fireEvent.keyDown(document.body, { key: "ArrowLeft", altKey: true });
    expect(result.current.place).toEqual(START);
    fireEvent.keyDown(document.body, { key: "ArrowRight", altKey: true });
    expect(result.current.place).toEqual(at());
    fireEvent.mouseUp(document.body, { button: 3 });
    expect(result.current.place).toEqual(START);
    fireEvent.mouseUp(document.body, { button: 4 });
    expect(result.current.place).toEqual(at());
  });

  it("ignores the shortcuts while a dialog is open", () => {
    const { result } = start();
    act(() => result.current.goTo(at()));
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    fireEvent.keyDown(document.body, { key: "ArrowLeft", altKey: true });
    fireEvent.mouseUp(document.body, { button: 3 });
    dialog.remove();
    expect(result.current.place).toEqual(at());
  });

  it.each(["low", "high"] as const)("keeps the shortcuts while a %s priority toast shows", async (priority) => {
    const { result } = start();
    act(() => result.current.goTo(at()));
    render(createElement(Toasts, { onOpenTask: () => {} }));
    let id = "";
    act(() => {
      id = toastManager.add({ priority });
    });
    await screen.findByRole(priority === "high" ? "alertdialog" : "dialog", { hidden: true });
    fireEvent.keyDown(document.body, { key: "ArrowLeft", altKey: true });
    expect(result.current.place).toEqual(START);
    fireEvent.mouseUp(document.body, { button: 4 });
    expect(result.current.place).toEqual(at());
    act(() => toastManager.close(id));
    cleanup();
  });

  it("ignores the shortcuts while an app dialog is open", async () => {
    const { result } = start();
    act(() => result.current.goTo(at()));
    const title = createElement(DialogTitle, null, "Confirm");
    render(createElement(Dialog, { open: true }, createElement(DialogContent, null, title)));
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.body, { key: "ArrowLeft", altKey: true });
    expect(result.current.place).toEqual(at());
    cleanup();
  });

  it("ignores a key that a control used", () => {
    // the sidebar resize handles use the arrow keys
    const { result } = start();
    act(() => result.current.goTo(at()));
    const handle = document.createElement("div");
    handle.addEventListener("keydown", (e) => e.preventDefault());
    document.body.append(handle);
    fireEvent.keyDown(handle, { key: "ArrowLeft", altKey: true });
    handle.remove();
    expect(result.current.place).toEqual(at());
  });
});
