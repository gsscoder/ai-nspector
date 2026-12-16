import { useRef, useState, type PointerEvent, type RefObject } from "react";

const DRAG_THRESHOLD_PX = 5;
const EDGE_PX = 28;
const SCROLL_STEP_PX = 10;
const SCROLL_INTERVAL_MS = 16;

export type DropTarget = { kind: "repo"; path: string } | { kind: "category"; id: number } | { kind: "ungroup" };

interface RepoDrag {
  path: string;
  name: string;
  x: number;
  y: number;
  target: DropTarget | null;
}

const REPO_PREFIX = "repo:";
const CATEGORY_PREFIX = "category:";

/** The `data-drop` attribute value that makes an element a drop target. */
export function dropValue(target: DropTarget) {
  switch (target.kind) {
    case "repo":
      return REPO_PREFIX + target.path;
    case "category":
      return CATEGORY_PREFIX + target.id;
    case "ungroup":
      return "ungroup";
  }
}

function parseDropValue(value: string | undefined): DropTarget | null {
  if (value === "ungroup") return { kind: "ungroup" };
  if (value?.startsWith(REPO_PREFIX)) return { kind: "repo", path: value.slice(REPO_PREFIX.length) };
  if (value?.startsWith(CATEGORY_PREFIX)) {
    const id = Number(value.slice(CATEGORY_PREFIX.length));
    return Number.isInteger(id) ? { kind: "category", id } : null;
  }
  return null;
}

function dropTargetAt(x: number, y: number) {
  return parseDropValue(document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]")?.dataset.drop);
}

/**
 * Drags a repo row with pointer events, because Tauri blocks HTML5 drag and drop on Windows.
 * The drag starts after a few pixels; `Escape` and `pointercancel` cancel it. `onDrop` runs once, on release over a `data-drop` element.
 */
export function useRepoDrag(listRef: RefObject<HTMLElement | null>, onDrop: (path: string, target: DropTarget) => void) {
  const [drag, setDrag] = useState<RepoDrag | null>(null);
  const afterDrag = useRef(false);

  function startDrag(e: PointerEvent<HTMLElement>, path: string, name: string) {
    afterDrag.current = false;
    if (e.button !== 0) return;
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startY = e.clientY;
    let x = startX;
    let y = startY;
    let active = false;
    let cancelled = false;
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
      setDrag({ path, name, x, y, target: dropTargetAt(x, y) });
    }

    function cancel() {
      cancelled = true;
    }

    function cancelOnEscape(k: KeyboardEvent) {
      if (k.key !== "Escape") return;
      cancel();
      handle.releasePointerCapture(e.pointerId);
    }

    // pointerup and pointercancel both end with lostpointercapture, so one listener finishes every drag.
    function finish() {
      window.clearInterval(scrollTimer);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointercancel", cancel);
      handle.removeEventListener("lostpointercapture", finish);
      window.removeEventListener("keydown", cancelOnEscape);
      setDrag(null);
      if (!active) return;
      afterDrag.current = true;
      // a drop that gets no click must not swallow a later keyboard activation
      window.setTimeout(() => { afterDrag.current = false; }, 100);
      const target = dropTargetAt(x, y);
      if (!cancelled && target) onDrop(path, target);
    }

    handle.setPointerCapture(e.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", finish);
    window.addEventListener("keydown", cancelOnEscape);
  }

  /** True for the click that follows a drag, so a drop never opens a repo. Call it from the click handler. */
  const isClickAfterDrag = () => {
    const after = afterDrag.current;
    afterDrag.current = false;
    return after;
  };

  return { drag, startDrag, isClickAfterDrag };
}
