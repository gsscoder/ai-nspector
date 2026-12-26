// Tests of isComplete: which fields each provider needs before the app can call it.
import { describe, expect, it } from "vitest";
import { isComplete } from "@/lib/llmConfigured";
import type { ConfigView, Provider } from "@/settingsApi";

const config = (provider: Provider, extra: Partial<ConfigView> = {}): ConfigView => ({
  id: 1,
  name: "A",
  provider,
  baseUrl: "http://localhost:11434/v1",
  model: "model-a",
  effort: "high",
  hasApiKey: false,
  ...extra,
});

describe("isComplete", () => {
  it.each([
    { name: "no configuration", value: undefined, complete: false },
    { name: "OpenAI-compatible without a key", value: config("openai"), complete: true },
    { name: "OpenAI-compatible without a URL", value: config("openai", { baseUrl: "" }), complete: false },
    { name: "OpenAI-compatible without a model", value: config("openai", { model: "" }), complete: false },
    { name: "Azure without a key", value: config("azure"), complete: false },
    { name: "Azure with a key", value: config("azure", { hasApiKey: true }), complete: true },
    { name: "Azure without a resource", value: config("azure", { hasApiKey: true, baseUrl: "" }), complete: false },
    { name: "Claude without a key", value: config("anthropic", { baseUrl: "" }), complete: false },
    { name: "Claude with a key and no URL", value: config("anthropic", { hasApiKey: true, baseUrl: "" }), complete: true },
  ])("$name: $complete", ({ value, complete }) => {
    expect(isComplete(value)).toBe(complete);
  });
});
