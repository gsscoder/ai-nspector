// Tests of GeneralSettings.tsx: the switch shows the saved value.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import GeneralSettings from "@/components/GeneralSettings";
import { deferred, mockCommands } from "@/test/ipc";

it("turns the switch back when the save fails", async () => {
  const save = deferred<null>();
  mockCommands({ save_general_settings: () => save.promise });
  render(<GeneralSettings general={{ aiCategoryNames: true }} helperConfigured />);
  const toggle = screen.getByRole("switch", { name: "Use AI to name new categories" });
  await act(async () => fireEvent.click(toggle));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await act(async () => save.reject("disk full"));
  // the app would show a choice that the next start does not have
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("alert").textContent).toBe("disk full");
});
