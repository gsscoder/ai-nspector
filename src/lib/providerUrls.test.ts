// Tests of providerUrls.ts: matchesProvider, the loose search of the base URL suggestions, and movesOrigin,
// which mirrors key_orphaned in src-tauri/src/settings.rs.
import { describe, expect, it } from "vitest";
import { matchesProvider, movesOrigin, PROVIDER_URLS } from "@/lib/providerUrls";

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

describe("movesOrigin", () => {
  // a wrong answer hides that the save deletes the stored key
  it.each([
    { stored: "https://api.a.com/v1", next: "https://api.a.com/v1", moves: false },
    { stored: "https://api.a.com/v1", next: "https://API.A.com:443/v2", moves: false },
    { stored: "https://api.a.com", next: "http://api.a.com", moves: true },
    { stored: "https://api.a.com", next: "https://api.b.com", moves: true },
    { stored: "http://localhost:8000", next: "http://localhost:8001", moves: true },
    // Azure stores a resource name, which is not a URL
    { stored: "my-resource", next: "My-Resource", moves: false },
    { stored: "my-resource", next: "other-resource", moves: true },
    { stored: "my-resource", next: "https://api.a.com", moves: true },
    // without "//" the host reads as a scheme: the origin is opaque, and Rust never finds two opaque origins equal
    { stored: "localhost:8000/v1", next: "localhost:8000/v1", moves: false },
    { stored: "localhost:8000/v1", next: "localhost:8001/v1", moves: true },
  ])("$stored to $next gives $moves", ({ stored, next, moves }) => {
    expect(movesOrigin(stored, next)).toBe(moves);
  });
});
