// Tests of the pure counting helpers in changes.ts.
import { describe, expect, it } from "vitest";
import { changedPerModule, changedPerProject, changesByPath } from "@/lib/changes";
import type { ChangedFile, Module, Project } from "@/types";

const project = (id: string, root: string): Project => ({
  id,
  name: id,
  language: "typescript",
  languages: ["typescript"],
  role: "frontend",
  frameworks: [],
  root,
  files: [],
  sample: false,
});

const change = (path: string, status: ChangedFile["status"] = "modified"): ChangedFile => ({ path, status });

const moduleOf = (id: string, files: Module["files"]): Module => ({ id, name: id, purpose: "", files });

describe("counts", () => {
  it("is empty without git, without changes or when the status is blocked", () => {
    expect(changesByPath(undefined).size).toBe(0);
    expect(changesByPath(null).size).toBe(0);
    expect(changesByPath({ branch: "main", commit: "abc", changes: null }).size).toBe(0);
  });

  it("counts changed files per project and per module", () => {
    const changes = changesByPath({
      branch: "main",
      commit: "abc",
      changes: { total: 3, files: [change("web/a.ts"), change("web/b.ts"), change("x.md")] },
    });
    const projects = [project("root", ""), project("web", "web")];
    expect(changedPerProject(changes, projects)).toEqual(new Map([["web", 2], ["root", 1]]));
    const core = moduleOf("core", [
      { path: "web/a.ts", primary: true },
      { path: "web/b.ts", primary: false },
    ]);
    expect(changedPerModule(changes, [core, moduleOf("idle", [{ path: "web/c.ts", primary: true }])])).toEqual(
      new Map([["core", 2]]),
    );
  });
});
