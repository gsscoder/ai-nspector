// Tests of ReportFindings.tsx: which module shows first and how a failed module shows.
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import ReportFindings from "@/components/ReportFindings";
import { makeReport } from "@/test/fixtures";
import type { ModuleReport } from "@/types";

const module = (moduleId: string, extra: Partial<ModuleReport>): ModuleReport => ({
  moduleId,
  moduleName: `Module ${moduleId}`,
  status: "done",
  text: "",
  error: null,
  paths: [],
  ...extra,
});

const report = makeReport({
  id: "r1",
  modules: [
    module("a", { status: "nothingFound" }),
    module("b", { text: "found a problem" }),
    module("c", { status: "failed", error: "request timed out" }),
  ],
});

const shownModule = () => screen.getByRole("heading").textContent;

beforeEach(() => {
  // jsdom has no scrollIntoView
  Element.prototype.scrollIntoView = () => {};
});

it("selects the first module with findings for an unknown id", () => {
  render(<ReportFindings report={report} selectedId="gone" onSelect={() => {}} />);
  expect(shownModule()).toBe("Module b");
  screen.getByText("found a problem");
});

it("shows the error of a failed module", () => {
  // a failed module must not read as one without findings
  render(<ReportFindings report={report} selectedId="c" onSelect={() => {}} />);
  expect(shownModule()).toBe("Module c");
  expect(screen.getByRole("alert").textContent).toBe("request timed out");
});
