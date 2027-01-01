export interface ProviderUrl {
  name: string;
  url: string;
}

// base URLs of OpenAI-compatible APIs: the backend appends `/chat/completions`
export const PROVIDER_URLS: readonly ProviderUrl[] = [
  { name: "OpenAI", url: "https://api.openai.com/v1" },
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { name: "DeepSeek", url: "https://api.deepseek.com" },
  { name: "Qwen (Alibaba, international)", url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
  { name: "Qwen (Alibaba, China)", url: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { name: "Mistral", url: "https://api.mistral.ai/v1" },
  { name: "xAI (Grok)", url: "https://api.x.ai/v1" },
  { name: "Groq", url: "https://api.groq.com/openai/v1" },
  { name: "Together AI", url: "https://api.together.ai/v1" },
  { name: "Fireworks", url: "https://api.fireworks.ai/inference/v1" },
  { name: "Cerebras", url: "https://api.cerebras.ai/v1" },
  { name: "Moonshot (Kimi)", url: "https://api.moonshot.ai/v1" },
  { name: "Z.ai (GLM)", url: "https://api.z.ai/api/paas/v4" },
  { name: "MiniMax", url: "https://api.minimax.io/v1" },
  { name: "Ollama (local)", url: "http://localhost:11434/v1" },
  { name: "LM Studio (local)", url: "http://localhost:1234/v1" },
];

const SEPARATORS = /[^a-z0-9]+/;

// Loose search: every word of the query is part of the name or the URL, spaces and punctuation ignored.
export function matchesProvider(entry: ProviderUrl, query: string): boolean {
  const trimmed = query.trim();
  // a picked URL must not narrow the list, so that the user can change provider
  if (PROVIDER_URLS.some(({ url }) => url === trimmed)) return true;
  const haystack = `${entry.name}${entry.url}`.toLowerCase().split(SEPARATORS).join("");
  return trimmed.toLowerCase().split(SEPARATORS).every((token) => haystack.includes(token));
}

/** Mirrors `key_orphaned` in src-tauri/src/settings.rs: a save that does this without a new key deletes the stored key. */
export function movesOrigin(storedUrl: string, newUrl: string): boolean {
  if (storedUrl === newUrl) return false;
  try {
    const stored = new URL(storedUrl).origin;
    // Rust never finds two opaque origins equal ("localhost:8000" parses with the scheme "localhost:")
    return stored === "null" || stored !== new URL(newUrl).origin;
  } catch {
    // an Azure resource name is not a URL
    return storedUrl.toLowerCase() !== newUrl.toLowerCase();
  }
}
