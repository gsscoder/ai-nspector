// Tests of the branch line data in repoHead.ts: the age text, the branch name, the head loads and the minute clock.
// Sources: the comments and code of src/lib/repoHead.ts, the command names in src/api.ts.
import { act, renderHook } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { mockWindows } from "@tauri-apps/api/mocks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { branchName, formatAge, useMinute, useRepoHeads } from "@/lib/repoHead";
import { callsOf, deferred, mockCommands, queued, type CommandHandler } from "@/test/ipc";
import type { RepoHead } from "@/types";

const SHOP = "/repos/shop";
const BLOG = "/repos/blog";

const headOn = (branch: string): RepoHead => ({ branch, commit: "aaa111", committedAt: 1_700_000_000 });

describe("branchName", () => {
  it("names the branch, else the short commit, else HEAD", () => {
    expect(branchName(headOn("main"))).toBe("main");
    expect(branchName({ branch: null, commit: "0123456789abcdef", committedAt: 1 })).toBe("0123456");
    expect(branchName({ branch: null, commit: null, committedAt: null })).toBe("HEAD");
  });
});

describe("formatAge", () => {
  const MINUTE = 60;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const COMMITTED_AT = 1_700_000_000;

  it.each([
    [-DAY, "now"],
    [0, "now"],
    [MINUTE - 1, "now"],
    [MINUTE, "1m"],
    [HOUR - 1, "59m"],
    [HOUR, "1h"],
    [DAY - 1, "23h"],
    [DAY, "1d"],
    [7 * DAY - 1, "6d"],
    [7 * DAY, "1w"],
    [30 * DAY - 1, "4w"],
    [30 * DAY, "1mo"],
    [60 * DAY, "2mo"],
    [360 * DAY, "11mo"],
    [365 * DAY - 1, "11mo"],
    [365 * DAY, "1y"],
    [730 * DAY, "2y"],
  ])("shows an age of %i seconds as %s", (ageSeconds, text) => {
    expect(formatAge(COMMITTED_AT, (COMMITTED_AT + ageSeconds) * 1000)).toBe(text);
  });
});

const NONE_KNOWN: never[] = []; // stable, as a memoized list is

describe("useRepoHeads", () => {
  beforeEach(() => mockWindows("main"));

  const mockHeads = (handler: CommandHandler) => mockCommands({ repo_head: handler }, { shouldMockEvents: true });

  // Renders the hook and lets the listeners subscribe.
  async function renderHeads(...paths: string[]) {
    const hook = renderHook((props: { paths: string[] }) => useRepoHeads(props.paths, NONE_KNOWN), { initialProps: { paths } });
    await act(async () => {});
    return hook;
  }

  const focus = () => act(() => emit("tauri://focus"));

  it("shows a repo while another one still loads", async () => {
    // a slow network folder must not hold back the other rows
    const slow = deferred<RepoHead | null>();
    const fast = deferred<RepoHead | null>();
    const calls = mockHeads(queued([slow, fast]));

    const { result } = await renderHeads(SHOP, BLOG);
    await act(async () => fast.resolve(headOn("main")));

    expect(callsOf(calls, "repo_head").map((c) => c.args)).toEqual([{ repoPath: SHOP }, { repoPath: BLOG }]);
    expect(result.current).toEqual(new Map([[BLOG, headOn("main")]]));

    await act(async () => slow.resolve(null));
    expect(result.current.get(SHOP)).toBeNull();
  });

  it("loads again only when the content of the path list changes", async () => {
    const calls = mockHeads(() => headOn("main"));
    const { result, rerender } = await renderHeads(SHOP);

    await act(async () => rerender({ paths: [SHOP] }));
    expect(callsOf(calls, "repo_head")).toHaveLength(1);

    await act(async () => rerender({ paths: [SHOP, BLOG] }));
    expect(result.current.get(BLOG)).toEqual(headOn("main"));
  });

  it("sends no request for an empty list", async () => {
    const calls = mockHeads(() => headOn("main"));
    await renderHeads();
    await focus();
    expect(callsOf(calls, "repo_head")).toHaveLength(0);
  });

  it("loads again on window focus and not on blur", async () => {
    // a terminal can switch the branch while the app is in the background
    let branch = "main";
    const calls = mockHeads(() => headOn(branch));
    const { result } = await renderHeads(SHOP);
    branch = "develop";

    await act(() => emit("tauri://blur"));
    expect(callsOf(calls, "repo_head")).toHaveLength(1);

    await focus();
    expect(result.current.get(SHOP)).toEqual(headOn("develop"));
  });

  it("keeps the same map when the answer did not change", async () => {
    const calls = mockHeads(() => headOn("main"));
    const { result } = await renderHeads(SHOP);
    const before = result.current;

    await focus();

    expect(callsOf(calls, "repo_head")).toHaveLength(2);
    expect(result.current).toBe(before);
  });

  it("ignores an older answer that arrives after a newer one", async () => {
    const older = deferred<RepoHead | null>();
    const newer = deferred<RepoHead | null>();
    mockHeads(queued([older, newer]));
    const { result } = await renderHeads(SHOP);
    await focus();

    await act(async () => newer.resolve(headOn("develop")));
    await act(async () => older.resolve(headOn("main")));

    expect(result.current.get(SHOP)).toEqual(headOn("develop"));
  });

  it("ignores an answer to a request from before a list change", async () => {
    const older = deferred<RepoHead | null>();
    const newer = deferred<RepoHead | null>();
    const blog = deferred<RepoHead | null>();
    mockHeads(queued([older, newer, blog]));
    const { result, rerender } = await renderHeads(SHOP);
    await act(async () => rerender({ paths: [SHOP, BLOG] }));

    await act(async () => newer.resolve(headOn("develop")));
    await act(async () => older.resolve(headOn("main")));

    expect(result.current.get(SHOP)).toEqual(headOn("develop"));
  });

  it("keeps the last head when a load fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let fails = false;
    mockHeads(() => (fails ? Promise.reject("git failed") : headOn("main")));
    const { result } = await renderHeads(SHOP);
    fails = true;

    await focus();

    expect(logged).toHaveBeenCalledWith("git failed");
    expect(result.current.get(SHOP)).toEqual(headOn("main"));
  });

  it("stops listening after unmount", async () => {
    const calls = mockHeads(() => headOn("main"));
    const { unmount } = await renderHeads(SHOP);
    unmount();
    await focus();
    expect(callsOf(calls, "repo_head")).toHaveLength(1);
  });
});

describe("useRepoHeads with heads of the caller", () => {
  beforeEach(() => mockWindows("main"));

  it("shows them in place of the loaded head, also after the caller stops to give them", async () => {
    mockCommands({ repo_head: () => ({ branch: "main", commit: null, committedAt: null }) }, { shouldMockEvents: true });
    const feature = { branch: "feature", commit: null, committedAt: null };
    const known = [["/r", feature] as const];
    const none: typeof known = [];
    const hook = renderHook((props) => useRepoHeads(props.paths, props.known), {
      initialProps: { paths: ["/r"], known: none },
    });
    await act(async () => {});
    expect(hook.result.current.get("/r")?.branch).toBe("main");

    hook.rerender({ paths: [], known });
    hook.rerender({ paths: [], known: none });

    expect(hook.result.current.get("/r")?.branch).toBe("feature");
  });
});

describe("useMinute", () => {
  it("updates each minute with one timer and clears it on unmount", () => {
    vi.useFakeTimers({ now: 1_000 });
    const { result, unmount } = renderHook(() => useMinute());
    expect(result.current).toBe(1_000);

    act(() => void vi.advanceTimersByTime(59_999));
    expect(result.current).toBe(1_000);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(61_000);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(result.current).toBe(121_000);

    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
