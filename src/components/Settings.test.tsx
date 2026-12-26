// Tests of Settings.tsx: the LLM configurations form. get_settings, save_config, remove_config and test_connection are
// mocked, so no test reaches a provider.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Settings from "@/components/Settings";
import type { ConfigView, SettingsView } from "@/settingsApi";
import { callsOf, mockCommands } from "@/test/ipc";

const config = (id: number, name: string, extra: Partial<ConfigView> = {}): ConfigView => ({
  id,
  name,
  provider: "openai",
  baseUrl: "https://api.example.com/v1",
  model: "model-a",
  effort: "high",
  hasApiKey: true,
  ...extra,
});

async function show(configs: ConfigView[], core: number | null = null) {
  const view: SettingsView = {
    roles: { core, helper: null },
    configs,
    general: { aiCategoryNames: false },
    confirmations: { analysisRuns: true, removeRepo: true, regeneratePrompt: true },
  };
  const calls = mockCommands({
    get_settings: () => view,
    save_config: () => 7,
    remove_config: () => null,
    test_connection: () => "Connection works.",
  });
  render(<Settings onSaved={() => {}} />);
  await screen.findByRole("group", { name: "Configurations" });
  return calls;
}

const field = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const keyField = () => field(/^API key/);
const type = (label: string | RegExp, value: string) => fireEvent.change(field(label), { target: { value } });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => act(async () => fireEvent.click(button(name)));

describe("Settings API key", () => {
  it("drops a typed key when the user changes the configuration", async () => {
    // a key typed for one server must not be saved for another one
    await show([config(1, "A"), config(2, "B")]);
    type(/^API key/, "sk-test");
    await click("B");
    await click("A");
    expect(keyField().value).toBe("");
  });

  it("drops a typed key when the user changes the provider", async () => {
    await show([]);
    type(/^API key/, "sk-test");
    await click("Claude");
    expect(keyField().value).toBe("");
  });

  it.each([
    { typed: "   ", sent: undefined }, // undefined keeps the stored key, "" would delete it
    { typed: "sk-test", sent: "sk-test" },
  ])("saves the typed key '$typed' as $sent", async ({ typed, sent }) => {
    const calls = await show([config(1, "A")]);
    type("Model", "model-b");
    type(/^API key/, typed);
    await click("Save");
    expect(callsOf(calls, "save_config").map((c) => c.args)).toStrictEqual([
      {
        id: 1,
        config: { name: "A", provider: "openai", baseUrl: "https://api.example.com/v1", model: "model-b", effort: "high" },
        apiKey: sent,
      },
    ]);
  });
});

describe("Settings connection test", () => {
  const order = (calls: { cmd: string }[]) =>
    calls.map((c) => c.cmd).filter((cmd) => cmd === "save_config" || cmd === "test_connection");

  it("saves a changed form first and tests the returned id", async () => {
    // the backend tests the saved configuration only
    const calls = await show([]);
    type("Name", "Local");
    type("Base URL", "http://localhost:11434/v1");
    type("Model", "model-a");
    await click("Test connection");
    expect(order(calls)).toEqual(["save_config", "test_connection"]);
    expect(callsOf(calls, "test_connection")[0].args).toEqual({ id: 7 });
    screen.getByText("Connection works.");
  });

  it("tests an unchanged configuration without a save", async () => {
    const calls = await show([config(1, "A")]);
    await click("Test connection");
    expect(order(calls)).toEqual(["test_connection"]);
    expect(callsOf(calls, "test_connection")[0].args).toEqual({ id: 1 });
  });
});

describe("Settings removal", () => {
  it("removes a configuration only after the confirmation", async () => {
    // the removal deletes the stored key
    const calls = await show([config(1, "A")]);
    await click("Remove configuration");
    await click("Cancel");
    await click("Remove configuration");
    expect(callsOf(calls, "remove_config")).toHaveLength(0);
    await click("Confirm remove");
    expect(callsOf(calls, "remove_config").map((c) => c.args)).toEqual([{ id: 1 }]);
  });

  it.each([
    { configs: [config(1, "A"), config(2, "B")], blocked: true },
    { configs: [config(1, "A")], blocked: false }, // the last one can go
  ])("blocks the removal of the Core configuration: $blocked", async ({ configs, blocked }) => {
    await show(configs, 1);
    expect(button("Remove configuration").disabled).toBe(blocked);
    expect(screen.queryByText(/Used as Core model/) !== null).toBe(blocked);
  });
});

describe("Settings unencrypted URL warning", () => {
  it.each([
    { url: "http://example.com/v1", warns: true },
    { url: "http://localhost:11434/v1", warns: false },
    { url: "http://127.0.0.1:1234/v1", warns: false },
    { url: "http://[::1]:1234/v1", warns: false },
    { url: "https://example.com/v1", warns: false },
  ])("warns for $url: $warns", async ({ url, warns }) => {
    // the key and the code structure travel unencrypted only to a remote http host
    await show([]);
    type("Base URL", url);
    const form = field("Base URL").closest("form");
    expect(form && within(form).queryByText(/would travel unencrypted/) !== null).toBe(warns);
  });
});
