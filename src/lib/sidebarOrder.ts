import type { SidebarItem } from "@/types";

/** A row of the sidebar that the user can drag. */
export type SidebarRef = { kind: "repo"; path: string } | { kind: "category"; id: number };

export type Side = "before" | "after";

/** Where a dragged row goes: to a place in the order, into a category or onto a repo to group both, or to the end of the list. */
export type DropTarget =
  | { kind: "beside"; ref: SidebarRef; side: Side }
  | { kind: "into"; ref: SidebarRef }
  | { kind: "end" };

export function sameRef(a: SidebarRef, b: SidebarRef) {
  return a.kind === "repo" ? b.kind === "repo" && a.path === b.path : b.kind === "category" && a.id === b.id;
}

/** Sorts entries without a position after the others. */
export function comparePosition(a: { position?: number }, b: { position?: number }) {
  if (a.position === b.position) return 0;
  return (a.position ?? Infinity) - (b.position ?? Infinity);
}

function insertBeside<T>(list: T[], index: number, side: Side, value: T) {
  const at = side === "before" ? index : index + 1;
  return [...list.slice(0, at), value, ...list.slice(at)];
}

/** Moves `source` to `target`; a repo beside a member of a category joins that category. Returns `items` when the move is not possible. */
export function moveItem(
  items: SidebarItem[],
  source: SidebarRef,
  target: Exclude<DropTarget, { kind: "into" }>,
): SidebarItem[] {
  const moved: SidebarItem | undefined =
    source.kind === "repo" ? source : items.find((item) => item.kind === "category" && item.id === source.id);
  if (!moved || (target.kind === "beside" && sameRef(target.ref, source))) return items;

  const others = items
    .filter((item) => !sameRef(item, source))
    .map((item) =>
      item.kind === "category" && source.kind === "repo"
        ? { ...item, repos: item.repos.filter((path) => path !== source.path) }
        : item,
    );
  if (target.kind === "end") return [...others, moved];

  const { ref, side } = target;
  const index = others.findIndex((item) => sameRef(item, ref));
  if (index >= 0) return insertBeside(others, index, side, moved);
  if (ref.kind !== "repo" || source.kind !== "repo") return items;
  return others.map((item) => {
    const memberIndex = item.kind === "category" ? item.repos.indexOf(ref.path) : -1;
    return item.kind === "category" && memberIndex >= 0
      ? { ...item, repos: insertBeside(item.repos, memberIndex, side, source.path) }
      : item;
  });
}
