import { createContext, useContext } from "react";
import type { ConfigView } from "@/settingsApi";

// undefined: not known yet or the load failed; the actions stay enabled and the backend reports its own errors.
export const LlmConfiguredContext = createContext<boolean | undefined>(undefined);

// True when the LLM is known to be not configured: every action that calls it must be disabled.
export function useLlmBlocked() {
  return useContext(LlmConfiguredContext) === false;
}

// Claude needs a model and its key (the base URL is fixed); Azure needs a model, a resource name and a key.
// For OpenAI-compatible servers the key is optional (local servers need none).
export function isComplete(config: ConfigView | undefined): boolean {
  return (
    config !== undefined &&
    config.model !== "" &&
    (config.provider === "anthropic"
      ? config.hasApiKey
      : config.baseUrl !== "" && (config.provider !== "azure" || config.hasApiKey))
  );
}
