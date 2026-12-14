// Tauri invoke wrappers for the LLM settings (Step 3). The API key is write-only:
// the backend never returns it, only whether one is stored.
import { invoke } from "@tauri-apps/api/core";
import type { SessionUi } from "@/types";

export type Provider = "openai" | "azure" | "anthropic";

/** Reasoning depth for Claude; the other providers ignore it. */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** One named configuration as the user edits it. The provider cannot change after the first save. */
export interface ConfigInput {
  name: string;
  provider: Provider;
  baseUrl: string;
  model: string;
  effort: Effort;
}

/** hasApiKey tells whether the configuration's own key entry holds a key. */
export interface ConfigView extends ConfigInput {
  id: number;
  hasApiKey: boolean;
}

/** configs keeps creation order; active is null until a configuration is saved. sidebarWidth is absent until the user resizes the sidebar. */
export interface SettingsView {
  active: number | null;
  configs: ConfigView[];
  sidebarWidth?: number;
}

export const getSettings = () => invoke<SettingsView>("get_settings");

export const saveSidebarWidth = (width: number) => invoke<void>("save_sidebar_width", { width });

/** Saves the configuration (`id` null creates one), makes it active and resolves with its id. apiKey: `undefined` keeps the key, `""` deletes it, other text replaces it. */
export const saveConfig = (id: number | null, config: ConfigInput, apiKey?: string) =>
  invoke<number>("save_config", { id, config, apiKey });

/** Deletes the stored key and the configuration; when it was active, no configuration is active. */
export const removeConfig = (id: number) => invoke<void>("remove_config", { id });

/** Tests the SAVED settings. Resolves with a short success text; rejects with an error text. */
export const testConnection = () => invoke<string>("test_connection");

export const loadSession = () => invoke<SessionUi>("load_session");

export const saveSession = (ui: SessionUi) => invoke<void>("save_session", { ui });
