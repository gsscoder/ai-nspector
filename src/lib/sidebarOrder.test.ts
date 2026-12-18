// Tests of moveItem in sidebarOrder.ts: where a dragged sidebar row lands.
// Sources: the doc comment and code of moveItem in src/lib/sidebarOrder.ts.
import { describe, expect, it } from "vitest";
import { moveItem } from "@/lib/sidebarOrder";
import type { SidebarItem } from "@/types";

// Category 1 holds /a and /b; /c and /d are top-level; category 2 holds /e.
const ITEMS: SidebarItem[] = [
  { kind: "category", id: 1, repos: ["/a", "/b"] },
  { kind: "repo", path: "/c" },
  { kind: "repo", path: "/d" },
  { kind: "category", id: 2, repos: ["/e"] },
];

const repo = (path: string) => ({ kind: "repo" as const, path });
const category = (id: number) => ({ kind: "category" as const, id });

describe("moveItem", () => {
  it("returns the same items when a row drops beside itself", () => {
    // the caller saves only a changed order; the same reference shows nothing changed
    expect(moveItem(ITEMS, repo("/c"), { kind: "beside", ref: repo("/c"), side: "after" })).toBe(ITEMS);
    expect(moveItem(ITEMS, category(1), { kind: "beside", ref: category(1), side: "before" })).toBe(ITEMS);
  });

  it("moves a category member dropped at the end out of its category and last", () => {
    // the end of the list is the way to ungroup a repo
    const moved = moveItem(ITEMS, repo("/a"), { kind: "end" });

    expect(moved).toEqual([
      { kind: "category", id: 1, repos: ["/b"] },
      { kind: "repo", path: "/c" },
      { kind: "repo", path: "/d" },
      { kind: "category", id: 2, repos: ["/e"] },
      { kind: "repo", path: "/a" },
    ]);
  });

  it("puts a top-level repo into a category before or after the member it drops beside", () => {
    // a repo beside a member of a category joins that category (doc comment)
    const before = moveItem(ITEMS, repo("/c"), { kind: "beside", ref: repo("/a"), side: "before" });
    const after = moveItem(ITEMS, repo("/c"), { kind: "beside", ref: repo("/a"), side: "after" });

    expect(before).toEqual([
      { kind: "category", id: 1, repos: ["/c", "/a", "/b"] },
      { kind: "repo", path: "/d" },
      { kind: "category", id: 2, repos: ["/e"] },
    ]);
    expect(after).toEqual([
      { kind: "category", id: 1, repos: ["/a", "/c", "/b"] },
      { kind: "repo", path: "/d" },
      { kind: "category", id: 2, repos: ["/e"] },
    ]);
  });

  it("takes a member out of its category when it drops beside a top-level repo", () => {
    // beside a top-level row means top-level
    const moved = moveItem(ITEMS, repo("/a"), { kind: "beside", ref: repo("/d"), side: "after" });

    expect(moved).toEqual([
      { kind: "category", id: 1, repos: ["/b"] },
      { kind: "repo", path: "/c" },
      { kind: "repo", path: "/d" },
      { kind: "repo", path: "/a" },
      { kind: "category", id: 2, repos: ["/e"] },
    ]);
  });

  it("returns the same items when a category drops beside a member of another category", () => {
    // categories do not nest
    expect(moveItem(ITEMS, category(2), { kind: "beside", ref: repo("/a"), side: "before" })).toBe(ITEMS);
  });

  it("returns the same items for an unknown category", () => {
    // a stale drag source must not change the order
    expect(moveItem(ITEMS, category(99), { kind: "end" })).toBe(ITEMS);
  });
});
