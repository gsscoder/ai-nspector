// Tests of the result line of one analysis.
import { describe, expect, it } from "vitest";
import { lastResult } from "@/lib/analysisResult";
import { makeReport } from "@/test/fixtures";
import type { ModuleReport } from "@/types";

const NOW = Date.parse("2026-12-20T10:00:00Z"); // two days after the report of the fixture

const entry = (moduleId: string, status: ModuleReport["status"]): ModuleReport => ({
  moduleId,
  moduleName: moduleId,
  status,
  text: "",
  error: null,
  paths: [],
});

const report = makeReport({
  id: "r",
  requested: 3,
  modules: [entry("a", "done"), entry("b", "failed"), entry("c", "nothingFound")],
});

describe("lastResult", () => {
  it("prefers findings over failures and counts them over the requested modules", () => {
    expect(lastResult([report], undefined, "hint", NOW).text).toBe("Findings in 1 of 3 · 2 d ago");
  });

  it("reads only the module of a module view", () => {
    expect(lastResult([report], "b", "hint", NOW).text).toBe("Failed");
    expect(lastResult([report], "c", "hint", NOW).text).toBe("Nothing found · 2 d ago");
  });

  it("leaves the date out of an outdated and of a cancelled result", () => {
    expect(lastResult([{ ...report, outdated: true }], undefined, "hint", NOW).text).toBe("Findings in 1 of 3");
    expect(lastResult([{ ...report, cancelled: true }], undefined, "hint", NOW).text).toBe("Cancelled · 3 of 3 finished");
  });

  it("takes the newest result of each module and is outdated when one of them is", () => {
    const later = makeReport({ id: "r2", createdAt: "2026-12-19T10:00:00Z", modules: [entry("b", "done")] });
    expect(lastResult([later, report], undefined, "hint", NOW).text).toBe("Findings in 2 of 3 · 1 d ago");
    expect(lastResult([later, { ...report, outdated: true }], undefined, "hint", NOW).outdated).toBe(true);
  });

  it("shows the hint of an analysis that did not run", () => {
    expect(lastResult([], undefined, "needless code", NOW).text).toBe("Not run · needless code");
  });
});
