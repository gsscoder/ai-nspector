// Tests of GeneralSettings.tsx: each switch shows the saved value, and a save sends every setting.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import GeneralSettings from "@/components/GeneralSettings";
import { callsOf, deferred, mockCommands } from "@/test/ipc";

it("turns the switch back when the save fails", async () => {
  const save = deferred<null>();
  mockCommands({ save_general_settings: () => save.promise });
  render(<GeneralSettings general={{ aiCategoryNames: true, aiDocSuggestions: false }} helperConfigured />);
  const toggle = screen.getByRole("switch", { name: "Use AI to name new categories" });
  await act(async () => fireEvent.click(toggle));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await act(async () => save.reject("disk full"));
  // the app would show a choice that the next start does not have
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("alert").textContent).toBe("disk full");
});

it("saves both settings when the overview file switch changes", async () => {
  const calls = mockCommands({ save_general_settings: () => null });
  render(<GeneralSettings general={{ aiCategoryNames: true, aiDocSuggestions: false }} helperConfigured />);
  const toggle = screen.getByRole("switch", { name: "Use AI to suggest overview files" });
  await act(async () => fireEvent.click(toggle));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  // a field that is not sent would load as its default
  expect(callsOf(calls, "save_general_settings").map((c) => c.args)).toEqual([
    { general: { aiCategoryNames: true, aiDocSuggestions: true } },
  ]);
});

it("disables both switches while a save is pending", async () => {
  const save = deferred<null>();
  const calls = mockCommands({ save_general_settings: () => save.promise });
  render(<GeneralSettings general={{ aiCategoryNames: false, aiDocSuggestions: false }} helperConfigured />);
  const names = screen.getByRole("switch", { name: "Use AI to name new categories" });
  const suggestions = screen.getByRole("switch", { name: "Use AI to suggest overview files" });
  await act(async () => fireEvent.click(names));
  expect(names.getAttribute("aria-disabled")).toBe("true");
  expect(suggestions.getAttribute("aria-disabled")).toBe("true");
  // a second save would send a value that the first one has not stored yet
  await act(async () => fireEvent.click(suggestions));
  expect(callsOf(calls, "save_general_settings")).toHaveLength(1);
  await act(async () => save.resolve(null));
  expect(names.getAttribute("aria-disabled")).toBeNull();
  expect(suggestions.getAttribute("aria-disabled")).toBeNull();
});
