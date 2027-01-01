// Tests of Settings.tsx: the LLM configurations form. get_settings, save_config, clone_config, remove_config and
// test_connection are mocked, so no test reaches a provider.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Settings from "@/components/Settings";
import type { ConfigView } from "@/settingsApi";
import { makeSettingsView } from "@/test/fixtures";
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
  let view = makeSettingsView({ roles: { core, helper: null }, configs });
  const calls = mockCommands({
    get_settings: () => view,
    save_config: () => 7,
    clone_config: () => {
      view = { ...view, configs: [...view.configs, config(7, "A (1)", { hasApiKey: false })] };
      return 7;
    },
    remove_config: () => null,
    set_model_role: () => {
      view = { ...view, roles: { ...view.roles, core: 1 } };
      return null;
    },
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

  it.each(["B", "+ New"])("clears the test status when the user selects the tab %s", async (tab) => {
    // the result of one configuration must not read as the result of another one
    await show([config(1, "A"), config(2, "B")]);
    await click("Test connection");
    screen.getByText("Connection works.");
    await click(tab);
    expect(screen.queryByText("Connection works.")).toBeNull();
  });

  it("tests an unchanged configuration without a save", async () => {
    const calls = await show([config(1, "A")]);
    await click("Test connection");
    expect(order(calls)).toEqual(["test_connection"]);
    expect(callsOf(calls, "test_connection")[0].args).toEqual({ id: 1 });
  });
});

describe("Settings clone", () => {
  it("clones the configuration and selects the copy", async () => {
    const calls = await show([config(1, "A")]);
    await click("Clone");
    expect(callsOf(calls, "clone_config").map((c) => c.args)).toEqual([{ id: 1 }]);
    expect(button("A (1)").getAttribute("aria-pressed")).toBe("true");
    screen.getByText("Configuration cloned");
  });

  it("blocks the clone while the form has unsaved changes", async () => {
    // the backend clones the saved configuration only
    await show([config(1, "A")]);
    expect(button("Clone").disabled).toBe(false);
    type("Model", "model-b");
    expect(button("Clone").disabled).toBe(true);
    expect(button("Clone").title).toBe("Save the changes before you clone");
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
  });

  it("blocks a pending confirmation when the configuration gets a role", async () => {
    // the removal of a configuration in use would leave its role without one
    await show([config(1, "A"), config(2, "B")]);
    await click("A");
    await click("Remove configuration");
    expect(button("Confirm remove").disabled).toBe(false);
    await act(async () => fireEvent.change(screen.getByRole("combobox", { name: "Core" }), { target: { value: "1" } }));
    expect(button("Confirm remove").disabled).toBe(true);
  });
});

describe("Settings stored key and a new address", () => {
  const dropHint = () => screen.queryByText(/deletes the stored key/);

  it.each([
    { url: "https://other.example.com/v1", drops: true },
    { url: "http://api.example.com/v1", drops: true },
    { url: "https://api.example.com:8443/v1", drops: true },
    { url: "https://api.example.com/v2", drops: false }, // same origin keeps the key
  ])("announces for $url that the key is deleted: $drops", async ({ url, drops }) => {
    await show([config(1, "A")]);
    type("Base URL", url);
    expect(dropHint() !== null).toBe(drops);
    expect(keyField().placeholder).toBe(drops ? "" : "Key stored");
    // a key is optional for this provider
    expect(button("Save").disabled).toBe(false);
  });

  it("blocks Save for a new Azure resource until the user enters its key", async () => {
    await show([config(1, "A", { provider: "azure", baseUrl: "my-resource" })]);
    type("Resource name", "other-resource");
    expect(dropHint()).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(button("Test connection").disabled).toBe(true);
    type(/^API key/, "sk-test");
    expect(button("Save").disabled).toBe(false);
  });

  it("keeps the key when only the case of the Azure resource name changes", async () => {
    await show([config(1, "A", { provider: "azure", baseUrl: "my-resource" })]);
    type("Resource name", "My-Resource");
    expect(dropHint()).toBeNull();
    expect(button("Save").disabled).toBe(false);
  });

  it("announces no deletion without a stored key", async () => {
    await show([config(1, "A", { hasApiKey: false })]);
    type("Base URL", "https://other.example.com/v1");
    expect(dropHint()).toBeNull();
  });
});

describe("Settings Claude model menu", () => {
  it("closes on the pick of a model", async () => {
    // an open menu would cover the fields below
    await show([]);
    await click("Claude");
    await click("Choose a Claude model");
    await act(async () => fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "claude-opus-5-5" })));
    expect(field("Model").value).toBe("claude-opus-5-5");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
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
    expect(form && within(form).queryByText(/code structure unencrypted/) !== null).toBe(warns);
  });
});

describe("Settings base URL suggestions", () => {
  const press = (key: string) => act(async () => fireEvent.keyDown(field("Base URL"), { key }));
  // a real keystroke carries an inputType; without one Base UI treats the change as autofill and stays closed
  const search = (value: string, label = "Base URL") =>
    act(async () => fireEvent.input(field(label), { target: { value }, inputType: "insertText" }));

  // the model role selects have options too: a suggestion is an option that shows a URL
  const suggestion = () => screen.queryByRole("option", { name: /https?:/ });

  it("fills the field with the selected suggestion", async () => {
    await show([]);
    await search("deep seek");
    await act(async () => fireEvent.click(screen.getByRole("option", { name: /DeepSeek/ })));
    expect(field("Base URL").value).toBe("https://api.deepseek.com");
  });

  it("selects the highlighted suggestion with Enter and does not save", async () => {
    const calls = await show([config(1, "A")]);
    await search("deep seek");
    await press("ArrowDown");
    await press("Enter");
    expect(field("Base URL").value).toBe("https://api.deepseek.com");
    expect(callsOf(calls, "save_config")).toHaveLength(0);
  });

  it("keeps a custom URL as typed", async () => {
    await show([]);
    await search("https://llm.internal/v1");
    expect(suggestion()).toBeNull();
    await act(async () => fireEvent.blur(field("Base URL")));
    expect(field("Base URL").value).toBe("https://llm.internal/v1");
  });

  it("closes the list on Escape and keeps the text", async () => {
    await show([]);
    await search("deep");
    screen.getByRole("option", { name: /DeepSeek/ });
    await press("Escape");
    expect(suggestion()).toBeNull();
    // a second Escape, with the list closed, must not clear the field either
    await press("Escape");
    expect(field("Base URL").value).toBe("deep");
  });

  it("offers no suggestions for an Azure resource name", async () => {
    await show([]);
    await click("Azure Foundry");
    await search("open", "Resource name");
    expect(suggestion()).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose a provider URL" })).toBeNull();
  });
});
