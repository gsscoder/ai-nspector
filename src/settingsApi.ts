// Tauri invoke wrappers for the LLM settings (Step 3). The API key is write-only:
// the backend never returns it, only whether one is stored.
import { invoke } from "@tauri-apps/api/core";

export type Provider = "openai" | "azure" | "anthropic";

/** Reasoning depth for Claude; the other providers ignore it. */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface LlmSettings {
  provider: Provider;
  baseUrl: string;
  model: string;
  effort: Effort;
}

/** hasApiKey covers OpenAI and Azure (shared entry); hasAnthropicApiKey covers Claude. */
export interface SettingsView extends LlmSettings {
  hasApiKey: boolean;
  hasAnthropicApiKey: boolean;
}

export const getSettings = () => invoke<SettingsView>("get_settings");

/** apiKey goes to the key of `settings.provider`: `undefined` keeps it, `""` deletes it, other text replaces it. */
export const saveSettings = (settings: LlmSettings, apiKey?: string) =>
  invoke<void>("save_settings", { settings, apiKey });

/** Deletes the stored key of the provider and nothing else; a missing key is not an error. */
export const removeApiKey = (provider: Provider) => invoke<void>("remove_api_key", { provider });

/** Tests the SAVED settings. Resolves with a short success text; rejects with an error text. */
export const testConnection = () => invoke<string>("test_connection");
