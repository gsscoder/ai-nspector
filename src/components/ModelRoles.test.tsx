// Tests of ModelRoles.tsx: the choice of the configuration of a role.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ModelRoles from "@/components/ModelRoles";
import type { ConfigView, SettingsView } from "@/settingsApi";
import { callsOf, mockCommands, type CommandHandler } from "@/test/ipc";

const config = (id: number): ConfigView => ({
  id,
  name: `Config ${id}`,
  provider: "openai",
  baseUrl: "http://localhost:11434/v1",
  model: "model-a",
  effort: "high",
  hasApiKey: false,
});

const view: SettingsView = {
  roles: { core: 1, helper: 1 },
  configs: [config(1), config(2)],
  general: { aiCategoryNames: false },
  confirmations: { analysisRuns: true, removeRepo: true, regeneratePrompt: true },
};

async function chooseHelper(save: CommandHandler) {
  const calls = mockCommands({ set_model_role: save });
  const onChanged = vi.fn();
  render(<ModelRoles view={view} onChanged={onChanged} />);
  await act(async () => fireEvent.change(screen.getByRole("combobox", { name: "Helper" }), { target: { value: "2" } }));
  return { calls, onChanged };
}

it("saves the chosen configuration for the role", async () => {
  const { calls, onChanged } = await chooseHelper(() => null);
  expect(callsOf(calls, "set_model_role").map((c) => c.args)).toEqual([{ role: "helper", id: 2 }]);
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("shows why the role cannot be saved", async () => {
  const { onChanged } = await chooseHelper(() => Promise.reject("settings are read-only"));
  expect(screen.getByRole("alert").textContent).toBe("settings are read-only");
  expect(onChanged).not.toHaveBeenCalled();
});
