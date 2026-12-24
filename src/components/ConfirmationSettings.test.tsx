// Tests of the Confirmations section of the Settings screen.
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ConfirmationSettings from "@/components/ConfirmationSettings";
import { ConfirmationsContext } from "@/lib/confirmations";

it("shows each choice and changes only the clicked one", () => {
  const setConfirmation = vi.fn();
  const confirmations = { analysisRuns: false, removeRepo: true, regeneratePrompt: true };
  render(
    <ConfirmationsContext.Provider value={{ confirmations, setConfirmation }}>
      <ConfirmationSettings />
    </ConfirmationsContext.Provider>,
  );
  const checked = (name: string) => screen.getByRole("switch", { name }).getAttribute("aria-checked");
  expect(checked("Run many analyses")).toBe("false");
  expect(checked("Remove a repository")).toBe("true");
  expect(checked("Regenerate an edited agent prompt")).toBe("true");

  fireEvent.click(screen.getByRole("switch", { name: "Run many analyses" }));
  expect(setConfirmation).toHaveBeenLastCalledWith("analysisRuns", true);
  fireEvent.click(screen.getByRole("switch", { name: "Regenerate an edited agent prompt" }));
  expect(setConfirmation).toHaveBeenLastCalledWith("regeneratePrompt", false);
});
