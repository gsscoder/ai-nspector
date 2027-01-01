// Test of the keys of the name editor in CategoryHeader.tsx.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CategoryHeader from "@/components/CategoryHeader";

describe("CategoryHeader name editor", () => {
  it("leaves Enter to the input method while it composes", () => {
    // Enter confirms the composed characters; a rename here saves a half-typed name
    const onRename = vi.fn();
    const onStopEdit = vi.fn();
    render(
      <CategoryHeader
        category={{ id: 1, name: "Old", collapsed: false }}
        holdsActive={false}
        naming={false}
        editing
        onPointerDown={() => {}}
        isClickAfterDrag={() => false}
        onSetCollapsed={() => {}}
        onStartEdit={() => {}}
        onStopEdit={onStopEdit}
        onRename={onRename}
      />,
    );
    const input = screen.getByRole("textbox", { name: "Category name" });
    fireEvent.change(input, { target: { value: "New" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onRename).not.toHaveBeenCalled();
    expect(onStopEdit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledExactlyOnceWith("New");
  });
});
