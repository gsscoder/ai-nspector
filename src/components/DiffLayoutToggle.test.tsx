// Tests of DiffLayoutToggle.tsx: the pressed state follows the context and a click sets the layout.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import DiffLayoutToggle from "@/components/DiffLayoutToggle";
import { DiffContext } from "@/lib/diffContext";

const show = (split: boolean, setSplit = vi.fn()) =>
  render(
    <DiffContext.Provider value={{ split, setSplit, openDiff: () => {} }}>
      <DiffLayoutToggle />
    </DiffContext.Provider>,
  );

describe("DiffLayoutToggle", () => {
  it("presses Unified when the layout is not split", () => {
    show(false);
    screen.getByRole("group", { name: "Diff layout" });
    expect(screen.getByRole("button", { name: "Unified" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Split" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("calls setSplit with the chosen layout", () => {
    const setSplit = vi.fn();
    show(false, setSplit);
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(setSplit).toHaveBeenCalledWith(true);
  });

  it("calls setSplit with false on Unified", () => {
    const setSplit = vi.fn();
    show(true, setSplit);
    expect(screen.getByRole("button", { name: "Split" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Unified" }));
    expect(setSplit).toHaveBeenCalledWith(false);
  });

});
