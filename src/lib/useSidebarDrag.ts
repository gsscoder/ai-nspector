import { useRef, useState, type PointerEvent, type RefObject } from "react";
import type { DropTarget, SidebarRef } from "@/lib/sidebarOrder";

const DRAG_THRESHOLD_PX = 5;
const EDGE_PX = 28;
const SCROLL_STEP_PX = 10;
const SCROLL_INTERVAL_MS = 16;

// The part at the top and bottom of a row that means "beside", not "into".
const BESIDE_PX = 8;

interface SidebarDrag {
  source: SidebarRef;
  name: string;
  x: number;
  y: number;
  target: DropTarget | null;
}

const REPO_PREFIX = "repo:";
const CATEGORY_PREFIX = "category:";
const CATEGORY_SELECTOR = `[data-drop^="${CATEGORY_PREFIX}"]`;

/** The `data-drop` attribute value of an element where a drop puts the row at the end of the list. */
export const DROP_END = "end";

/** The `data-drop` attribute value that makes the element of a row a drop target. */
export const dropValue = (ref: SidebarRef) =>
  ref.kind === "repo" ? REPO_PREFIX + ref.path : CATEGORY_PREFIX + ref.id;

function parseDropValue(value: string | undefined): SidebarRef | null {
  if (value?.startsWith(REPO_PREFIX)) return { kind: "repo", path: value.slice(REPO_PREFIX.length) };
  if (value?.startsWith(CATEGORY_PREFIX)) {
    const id = Number(value.slice(CATEGORY_PREFIX.length));
    return Number.isInteger(id) ? { kind: "category", id } : null;
  }
  return null;
}

function dropTargetAt(source: SidebarRef, x: number, y: number): DropTarget | null {
  const hovered = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]");
  if (!hovered) return null;
  if (hovered.dataset.drop === DROP_END) return { kind: "end" };

  const category = hovered.closest<HTMLElement>(CATEGORY_SELECTOR);
  // A category cannot go into another one, so its members count as a part of it.
  const row = source.kind === "category" ? (category ?? hovered) : hovered;
  const ref = parseDropValue(row.dataset.drop);
  if (!ref) return null;

  const { top, bottom } = row.getBoundingClientRect();
  const isMember = category !== null && category !== row;
  if (source.kind === "repo" && !isMember && y >= top + BESIDE_PX && y <= bottom - BESIDE_PX) return { kind: "into", ref };
  return { kind: "beside", ref, side: y < (top + bottom) / 2 ? "before" : "after" };
}

/**
 * Drags a repo or category row with pointer events, because Tauri blocks HTML5 drag and drop on Windows.
 * The drag starts after a few pixels; `Escape` and `pointercancel` cancel it. `onDrop` runs once, on release over a `data-drop` element.
 */
export function useSidebarDrag(listRef: RefObject<HTMLElement | null>, onDrop: (source: SidebarRef, target: DropTarget) => void) {
  const [drag, setDrag] = useState<SidebarDrag | null>(null);
  const afterDrag = useRef(false);

  function startDrag(e: PointerEvent<HTMLElement>, source: SidebarRef, name: string) {
    afterDrag.current = false;
    if (e.button !== 0) return;
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startY = e.clientY;
    let x = startX;
    let y = startY;
    let active = false;
    let cancelled = false;
    let escaped = false; // the button is still down after an Escape
    let scrollTimer: number | undefined;

    function scrollNearEdge() {
      const list = listRef.current;
      if (!list) return;
      const { top, bottom } = list.getBoundingClientRect();
      if (y < top + EDGE_PX) list.scrollBy({ top: -SCROLL_STEP_PX });
      else if (y > bottom - EDGE_PX) list.scrollBy({ top: SCROLL_STEP_PX });
    }

    function move(m: globalThis.PointerEvent) {
      x = m.clientX;
      y = m.clientY;
      if (!active) {
        if (Math.hypot(x - startX, y - startY) < DRAG_THRESHOLD_PX) return;
        active = true;
        scrollTimer = window.setInterval(scrollNearEdge, SCROLL_INTERVAL_MS);
      }
      setDrag({ source, name, x, y, target: dropTargetAt(source, x, y) });
    }

    function cancel() {
      cancelled = true;
    }

    function cancelOnEscape(k: KeyboardEvent) {
      if (k.key !== "Escape") return;
      cancel();
      escaped = true;
      handle.releasePointerCapture(e.pointerId);
    }

    // A row that leaves the document loses the capture to the document. No release on the row can follow: cancel.
    function cancelRemoved(l: globalThis.PointerEvent) {
      if (l.target !== document || l.pointerId !== e.pointerId) return;
      cancel();
      finish();
    }

    // pointerup and pointercancel both end with lostpointercapture, so this finishes every drag of a row that stays.
    function finish() {
      window.clearInterval(scrollTimer);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointercancel", cancel);
      handle.removeEventListener("lostpointercapture", finish);
      document.removeEventListener("lostpointercapture", cancelRemoved);
      window.removeEventListener("keydown", cancelOnEscape);
      setDrag(null);
      if (!active) return;
      afterDrag.current = true;
      // a drop that gets no click must not swallow a later keyboard activation
      const expire = () => window.setTimeout(() => { afterDrag.current = false; }, 100);
      if (escaped) {
        window.addEventListener("pointerup", expire, { once: true });
        window.addEventListener("pointercancel", expire, { once: true });
      } else expire();
      const target = dropTargetAt(source, x, y);
      if (!cancelled && target) onDrop(source, target);
    }

    handle.setPointerCapture(e.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", finish);
    document.addEventListener("lostpointercapture", cancelRemoved);
    window.addEventListener("keydown", cancelOnEscape);
  }

  /** True for the click that follows a drag, so a drop never opens a repo or collapses a category. Call it from the click handler. */
  const isClickAfterDrag = () => {
    const after = afterDrag.current;
    afterDrag.current = false;
    return after;
  };

  return { drag, startDrag, isClickAfterDrag };
}
