// Tests of parseModuleNames: it reads the module names from JSON that is still streaming.
import { expect, it } from "vitest";
import { parseModuleNames } from "@/lib/moduleNames";

it("returns only the complete names of partial JSON", () => {
  expect(parseModuleNames('{"modules":[{"name":"Core","files":[]},{"name" : "UI"},{"name":"Sto')).toEqual(["Core", "UI"]);
});

it("decodes escapes and skips a name with an invalid escape", () => {
  const json = String.raw`[{"name":"A \"b\" \u00e9"},{"name":"bad\q"},{"name":"C\\D"}]`;
  expect(parseModuleNames(json)).toEqual(['A "b" é', "C\\D"]);
});
