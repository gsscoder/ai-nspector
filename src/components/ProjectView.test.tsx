// Tests of the reload of ProjectView.tsx after a file change.
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ProjectView from "@/components/ProjectView";
import { EMPTY_FS, recordChange, type FsChanges } from "@/lib/fsChanges";
import { callsOf, mockCommands, type CommandHandler } from "@/test/ipc";
import type { ModulesFile, Project } from "@/types";

const project: Project = {
  id: "package.json",
  name: "app",
  root: "apps/web",
  language: "typescript",
  languages: ["typescript"],
  role: "frontend",
  frameworks: [],
  files: ["apps/web/a.ts"],
  sample: false,
};

const modules: ModulesFile = {
  project: "package.json",
  model: "test-model",
  outdated: false,
  generatedAt: "2026-12-18T00:00:00Z",
  durationSecs: 1,
  cacheKey: "k",
  modules: [],
};

const changed = (path: string) =>
  recordChange(EMPTY_FS, { root: "/repo", paths: [path], all: false, git: false, structural: false });

function show(loadModules: CommandHandler) {
  const calls = mockCommands({
    load_modules: loadModules,
    list_analyses: () => [],
    list_reports: () => ({ reports: [], changed: [] }),
  });
  const setData = vi.fn();
  const view = (fs: FsChanges, data: ModulesFile | null) => (
    <ProjectView
      repoRoot="/repo"
      commit={null}
      changes={new Map()}
      repoName="repo"
      project={project}
      active
      overview={undefined}
      onCreateOverview={() => {}}
      onOpenModule={() => {}}
      data={data}
      setData={setData}
      view="modules"
      onViewChange={() => {}}
      flowId={undefined}
      onFlowChange={() => {}}
      fs={fs}
    />
  );
  const { rerender } = render(view(EMPTY_FS, null));
  return {
    setData,
    count: (cmd: string) => callsOf(calls, cmd).length,
    change: (path: string) => rerender(view(changed(path), modules)),
  };
}

describe("ProjectView reload", () => {
  it("loads the modules and reports again when a folder above the project changes", async () => {
    const { count, change } = show(() => modules);
    await waitFor(() => expect(count("list_reports")).toBe(1));
    change("apps");
    await waitFor(() => expect(count("load_modules")).toBe(2));
    await waitFor(() => expect(count("list_reports")).toBe(2));
  });

  it("keeps the modules when a reload fails", async () => {
    let fail = false;
    const { count, change, setData } = show(() => {
      if (fail) throw "half-written file";
      return modules;
    });
    await waitFor(() => expect(setData).toHaveBeenCalledTimes(1));
    fail = true;
    change("apps/web/a.ts");
    await waitFor(() => expect(count("load_modules")).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setData).toHaveBeenCalledTimes(1);
  });
});
