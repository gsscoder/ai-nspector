import { expect, it } from "vitest";
import { formatTokens } from "@/lib/tokens";

it.each([
  [0, "0"],
  [999.4, "999"],
  [999.6, "1.0k"],
  [1000, "1.0k"],
  [1690, "1.7k"],
  [9949, "9.9k"],
  [9950, "10k"],
  [9999, "10k"],
  [10_000, "10k"],
  [20_400, "20k"],
])("formats %d tokens as %s", (tokens, text) => {
  expect(formatTokens(tokens)).toBe(text);
});
