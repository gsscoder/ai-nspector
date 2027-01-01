// Tests of isClickAfterDrag in useSidebarDrag.ts: the click of the release that follows a drag cancelled by Escape.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useRef } from "react";
import { useSidebarDrag } from "@/lib/useSidebarDrag";

const POINTER = { pointerId: 1, button: 0 };
const LATER_MS = 1000; // well past the 100 ms in which the hook waits for the click

function Row({ onClick }: { onClick: () => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  const { startDrag, isClickAfterDrag } = useSidebarDrag(listRef, () => {});
  return (
    <div ref={listRef}>
      <button
        onPointerDown={(e) => startDrag(e, { kind: "repo", path: "/r/one" }, "one")}
        onClick={() => { if (!isClickAfterDrag()) onClick(); }}
      >
        row
      </button>
    </div>
  );
}

// Drags the row and presses Escape; the button of the mouse stays down.
function escapeDrag() {
  vi.useFakeTimers();
  const onClick = vi.fn();
  render(<Row onClick={onClick} />);
  const row = screen.getByRole("button");
  // jsdom has no pointer capture and no elementFromPoint
  row.setPointerCapture = vi.fn();
  row.releasePointerCapture = vi.fn();
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
  fireEvent.pointerDown(row, { ...POINTER, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(row, { ...POINTER, clientX: 20, clientY: 20 });
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.lostPointerCapture(row, POINTER);
  act(() => { vi.advanceTimersByTime(LATER_MS); });
  return { row, onClick };
}

// a cancelled drag must not open the repo when the user lets go of the button
it("swallows the click of a release that comes long after Escape", () => {
  const { row, onClick } = escapeDrag();
  fireEvent.pointerUp(row, POINTER);
  fireEvent.click(row);
  expect(onClick).not.toHaveBeenCalled();
});

// a release outside the row gives no click: a later keyboard activation must work
it("accepts a click again when the release gave none", () => {
  const { row, onClick } = escapeDrag();
  fireEvent.pointerUp(window, POINTER);
  act(() => { vi.advanceTimersByTime(LATER_MS); });
  fireEvent.click(row);
  expect(onClick).toHaveBeenCalledOnce();
});
