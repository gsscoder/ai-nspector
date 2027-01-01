// Tests of useSidebarDrag: how a drag of a sidebar row ends.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import type { DropTarget, SidebarRef } from "@/lib/sidebarOrder";
import { DROP_END, useSidebarDrag } from "@/lib/useSidebarDrag";

const SOURCE: SidebarRef = { kind: "repo", path: "/r/one" };
const POINTER = { pointerId: 1, button: 0 };

interface ListProps {
  onDrop: (source: SidebarRef, target: DropTarget) => void;
  withRow: boolean;
}

function List({ onDrop, withRow }: ListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const { drag, startDrag } = useSidebarDrag(listRef, onDrop);
  return (
    <div ref={listRef}>
      {withRow && <button onPointerDown={(e) => startDrag(e, SOURCE, "one")}>row</button>}
      <div data-drop={DROP_END}>end</div>
      {drag && <output>dragging</output>}
    </div>
  );
}

// jsdom has no pointer capture, no scrolling, no layout and no elementFromPoint
function startDragOverEnd() {
  vi.useFakeTimers();
  const onDrop = vi.fn();
  const view = render(<List onDrop={onDrop} withRow />);
  const row = screen.getByRole("button");
  row.setPointerCapture = vi.fn();
  row.releasePointerCapture = vi.fn();
  const list = row.parentElement;
  if (list) list.scrollBy = vi.fn();
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => screen.getByText("end") });
  fireEvent.pointerDown(row, { ...POINTER, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(row, { ...POINTER, clientX: 20, clientY: 20 });
  expect(screen.queryByRole("status")).not.toBeNull();
  const removeRow = () => view.rerender(<List onDrop={onDrop} withRow={false} />);
  return { row, onDrop, removeRow };
}

const expectDragOver = () => {
  expect(screen.queryByRole("status")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
};

describe("useSidebarDrag", () => {
  it("drops the row on release", () => {
    const { row, onDrop } = startDragOverEnd();
    fireEvent.lostPointerCapture(row, POINTER);
    act(() => { vi.runOnlyPendingTimers(); });
    expect(onDrop).toHaveBeenCalledExactlyOnceWith(SOURCE, { kind: "end" });
  });

  it.each([
    { name: "Escape", cancel: () => fireEvent.keyDown(window, { key: "Escape" }) },
    { name: "pointercancel", cancel: (row: HTMLElement) => fireEvent.pointerCancel(row, POINTER) },
  ])("cancels on $name", ({ cancel }) => {
    const { row, onDrop } = startDragOverEnd();
    cancel(row);
    fireEvent.lostPointerCapture(row, POINTER);
    act(() => { vi.runOnlyPendingTimers(); });
    expectDragOver();
    expect(onDrop).not.toHaveBeenCalled();
  });

  // per Pointer Events, a removed capture target gets no lostpointercapture: the document gets it
  it("cancels when the dragged row leaves the document", () => {
    const { onDrop, removeRow } = startDragOverEnd();
    const removeListener = vi.spyOn(window, "removeEventListener");
    removeRow();
    fireEvent.lostPointerCapture(document, POINTER);
    act(() => { vi.runOnlyPendingTimers(); });
    expectDragOver();
    expect(removeListener).toHaveBeenCalledWith("keydown", expect.any(Function));
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("ignores the capture that another pointer loses", () => {
    const { onDrop } = startDragOverEnd();
    fireEvent.lostPointerCapture(document, { pointerId: 2 });
    expect(screen.queryByRole("status")).not.toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
    fireEvent.lostPointerCapture(document, POINTER);
  });
});
