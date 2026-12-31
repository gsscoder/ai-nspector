// Tests of matchesProvider: the loose search of the base URL suggestions.
import { describe, expect, it } from "vitest";
import { matchesProvider, PROVIDER_URLS } from "@/lib/providerUrls";

const names = (query: string) =>
  PROVIDER_URLS.filter((entry) => matchesProvider(entry, query)).map((entry) => entry.name);
const all = PROVIDER_URLS.map((entry) => entry.name);

describe("matchesProvider", () => {
  it.each([
    { query: "deep seek", found: ["DeepSeek"] },
    { query: "Deep Seek", found: ["DeepSeek"] },
    { query: "open router", found: ["OpenRouter"] },
    { query: "qwen", found: ["Qwen (Alibaba, international)", "Qwen (Alibaba, China)"] },
    { query: "http://my-server:8000/v1", found: [] },
  ])("$query finds $found", ({ query, found }) => {
    expect(names(query)).toEqual(found);
  });

  it.each(["", "   ", "https://api.deepseek.com", " https://api.openai.com/v1 "])(
    "lists all providers for %j",
    (query) => {
      expect(names(query)).toEqual(all);
    },
  );
});
