// Tests of the change log and the stale rule in fsChanges.ts.
// Sources: the comments and code of src/lib/fsChanges.ts, the event shape in src/types.ts.
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EMPTY_FS, isStale, recordChange, useFsReload, type FsChanges } from "@/lib/fsChanges";
import type { RepoChanged } from "@/types";

const event = (paths: string[], all = false): RepoChanged => ({
  root: "/repos/shop",
  paths,
  all,
  git: false,
  structural: false,
});

const anyPath = "";
const inWeb = "web";

describe("recordChange", () => {
  it("counts a revision per event and stamps each path", () => {
    const fs = recordChange(recordChange(EMPTY_FS, event(["a.ts", "b.ts"])), event(["a.ts"]));
    expect(fs).toEqual({ revision: 2, allAt: 0, touched: { "a.ts": 2, "b.ts": 1 } });
  });

  it("sets allAt when events were lost", () => {
    expect(recordChange(EMPTY_FS, event([], true)).allAt).toBe(1);
  });

  it("does not change the previous log", () => {
    recordChange(EMPTY_FS, event(["a.ts"]));
    expect(EMPTY_FS).toEqual({ revision: 0, allAt: 0, touched: {} });
  });
});

describe("recordChange with lost events", () => {
  it("makes a view loaded before it stale and keeps the touched paths", () => {
    const fs = recordChange(recordChange(EMPTY_FS, event(["a.ts"])), event([], true));
    expect(fs).toEqual({ revision: 2, allAt: 2, touched: { "a.ts": 1 } });
    expect(isStale(fs, 1, "web")).toBe(true);
    expect(isStale(fs, 2, "web")).toBe(false);
  });
});

describe("isStale", () => {
  it("is stale only for a path in scope that changed after the load", () => {
    const fs = recordChange(recordChange(EMPTY_FS, event(["web/a.ts"])), event(["api/b.py"]));
    expect(isStale(fs, 0, inWeb)).toBe(true);
    expect(isStale(fs, 1, inWeb)).toBe(false);
    expect(isStale(fs, 1, anyPath)).toBe(true);
  });

  it("is stale when a folder that holds the scope changed", () => {
    const fs = recordChange(EMPTY_FS, event(["apps"]));
    expect(isStale(fs, 0, "apps/web")).toBe(true);
    expect(isStale(fs, 0, "apps-old/web")).toBe(false);
  });

  it("is not stale without a change", () => {
    expect(isStale(EMPTY_FS, 0, anyPath)).toBe(false);
  });
});

describe("useFsReload", () => {
  const render = (initial: { fs: FsChanges; visible: boolean }) =>
    renderHook(({ fs, visible }) => useFsReload(fs, inWeb, visible), { initialProps: initial });

  it("starts at zero for a log it did not miss", () => {
    const fs = recordChange(EMPTY_FS, event(["web/a.ts"]));
    expect(render({ fs, visible: true }).result.current).toBe(0);
  });

  it("counts a visible stale change once", () => {
    const view = render({ fs: EMPTY_FS, visible: true });
    const fs = recordChange(EMPTY_FS, event(["web/a.ts"]));
    view.rerender({ fs, visible: true });
    expect(view.result.current).toBe(1);
    view.rerender({ fs, visible: true });
    expect(view.result.current).toBe(1);
  });

  it("ignores a path out of scope", () => {
    const view = render({ fs: EMPTY_FS, visible: true });
    view.rerender({ fs: recordChange(EMPTY_FS, event(["api/b.py"])), visible: true });
    expect(view.result.current).toBe(0);
  });

  it("keeps a hidden view stale until it shows", () => {
    const view = render({ fs: EMPTY_FS, visible: false });
    const fs = recordChange(EMPTY_FS, event(["web/a.ts"]));
    view.rerender({ fs, visible: false });
    expect(view.result.current).toBe(0);
    view.rerender({ fs, visible: true });
    expect(view.result.current).toBe(1);
  });
});
