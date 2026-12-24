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

export interface General {
  aiCategoryNames: boolean;
  confirmAnalysisRuns: boolean; // ask before a run of more than one LLM request
}

/** A job class of the app: Core does the main work, Helper the small tasks. */
export type ModelRole = "core" | "helper";

/** The configuration id of each role; null until the user or the first save sets it. */
export interface ModelRoles {
  core: number | null;
  helper: number | null;
}

/** configs keeps creation order. sidebarWidth is absent until the user resizes the sidebar. */
export interface SettingsView {
  roles: ModelRoles;
  configs: ConfigView[];
  general: General;
  sidebarWidth?: number;
}

export const getSettings = () => invoke<SettingsView>("get_settings");

/** Changes only the options in `general`. */
export const saveGeneralSettings = (general: Partial<General>) => invoke<void>("save_general_settings", { general });

export const saveSidebarWidth = (width: number) => invoke<void>("save_sidebar_width", { width });

/** Saves the configuration (`id` null creates one) and resolves with its id. apiKey: `undefined` keeps the key, `""` deletes it, other text replaces it. */
export const saveConfig = (id: number | null, config: ConfigInput, apiKey?: string) =>
  invoke<number>("save_config", { id, config, apiKey });

/** Deletes the stored key and the configuration; rejects while a role uses it, unless it is the last one. */
export const removeConfig = (id: number) => invoke<void>("remove_config", { id });

export const setModelRole = (role: ModelRole, id: number) => invoke<void>("set_model_role", { role, id });

/** Tests the SAVED configuration `id`. Resolves with a short success text; rejects with an error text. */
export const testConnection = (id: number) => invoke<string>("test_connection", { id });

export const loadSession = () => invoke<SessionUi>("load_session");

export const saveSession = (ui: SessionUi) => invoke<void>("save_session", { ui });
