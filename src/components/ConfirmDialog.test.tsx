// Tests of the "Do not ask again" choice of the confirmation dialog.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ConfirmDialog from "@/components/ConfirmDialog";
import { ALL_CONFIRMATIONS, ConfirmationsContext } from "@/lib/confirmations";
import type { ConfirmationId } from "@/settingsApi";

function show(confirmation?: ConfirmationId) {
  const setConfirmation = vi.fn();
  const onConfirm = vi.fn();
  render(
    <ConfirmationsContext.Provider value={{ confirmations: ALL_CONFIRMATIONS, setConfirmation }}>
      <ConfirmDialog
        title="Sure?"
        description=""
        action="Do it"
        confirmation={confirmation}
        onConfirm={onConfirm}
        onClose={() => {}}
      />
    </ConfirmationsContext.Provider>,
  );
  return { setConfirmation, onConfirm };
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("ConfirmDialog", () => {
  it("offers no choice for a question that always shows", () => {
    show();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("saves the choice with the confirm button only", () => {
    const { setConfirmation, onConfirm } = show("removeRepo");
    fireEvent.click(screen.getByRole("checkbox"));
    click("Cancel");
    expect(setConfirmation).not.toHaveBeenCalled();
    click("Do it");
    expect(setConfirmation).toHaveBeenCalledExactlyOnceWith("removeRepo", false);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("keeps the question when the box is not checked", () => {
    const { setConfirmation, onConfirm } = show("removeRepo");
    click("Do it");
    expect(setConfirmation).not.toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
