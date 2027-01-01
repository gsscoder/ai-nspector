// Tests of ReportsView.tsx: the deletion of a report, the reports that cannot show as usual and the analysis filter.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import ReportsView from "@/components/ReportsView";
import type { ReportSelection } from "@/lib/reports";
import { makeReport } from "@/test/fixtures";
import { callsOf, mockCommands, type CommandHandler } from "@/test/ipc";
import type { ReportList } from "@/types";

const older = makeReport({ id: "r1", model: "model-r1", createdAt: "2026-12-18T10:00:00Z" });
const newer = makeReport({ id: "r2", model: "model-r2", createdAt: "2026-12-19T10:00:00Z" });
const both: ReportList = { reports: [newer, older], changed: [] };

function Harness({ repoRoot, initial }: { repoRoot: string; initial: ReportSelection }) {
  const [selection, setSelection] = useState(initial);
  return (
    <ReportsView
      repoRoot={repoRoot}
      repoName="repo"
      projectId="app"
      projectName="app"
      scope={{ kind: "project" }}
      analyses={[]}
      selection={selection}
      onSelect={setSelection}
    />
  );
}

// Holds the selection and sets it from outside, as a task or a badge does.
function Requesting({ repoRoot, requested }: { repoRoot: string; requested: string }) {
  const [selection, setSelection] = useState<ReportSelection>({ tab: "findings" });
  return (
    <>
      <button onClick={() => setSelection({ reportId: requested, tab: "findings" })}>request</button>
      <ReportsView
        repoRoot={repoRoot}
        repoName="repo"
        projectId="app"
        projectName="app"
        scope={{ kind: "project" }}
        analyses={[]}
        selection={selection}
        onSelect={setSelection}
      />
    </>
  );
}

// A repo root per test: the store keeps the lists for the whole file.
async function show(repoRoot: string, list: ReportList, reportId?: string, remove: CommandHandler = () => null) {
  const calls = mockCommands({ list_reports: () => list, delete_report: remove });
  await act(async () => {
    render(<Harness repoRoot={repoRoot} initial={{ reportId, tab: "findings" }} />);
  });
  return () => callsOf(calls, "delete_report").map((c) => c.args);
}

const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const confirm = () =>
  act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" })));

describe("ReportsView deletion", () => {
  it("deletes the shown report only after the confirmation", async () => {
    // a delete cannot be undone
    const deleted = await show("/delete", both, "r1");
    await click("Delete");
    await click("Cancel");
    await click("Delete");
    expect(deleted()).toEqual([]);
    await confirm();
    expect(deleted()).toEqual([{ repoPath: "/delete", projectId: "app", reportId: "r1" }]);
  });

  it("shows why a report cannot be deleted", async () => {
    await show("/locked", both, "r1", () => Promise.reject("locked"));
    await click("Delete");
    await confirm();
    expect(screen.getByRole("alert").textContent).toBe("Cannot delete the report: locked");
    screen.getByText("model-r1");
  });
});

describe("ReportsView unusual reports", () => {
  it("does not replace a missing requested report on its own", async () => {
    // the user would read or delete another report as the requested one
    await show("/missing", both, "gone");
    screen.getByText(/The requested report is not available/);
    expect(screen.queryByText("model-r2")).toBeNull();
    await click("Show newest report");
    screen.getByText("model-r2");
  });

  it("offers only the deletion of a report file changed outside the app", async () => {
    const deleted = await show("/changed", { reports: [], changed: ["c1"] });
    screen.getByText(/You can only delete it/);
    expect(screen.queryByRole("group", { name: "Report view" })).toBeNull();
    await click("Delete");
    await confirm();
    expect(deleted()).toEqual([{ repoPath: "/changed", projectId: "app", reportId: "c1" }]);
  });

  it("warns that an unsaved report is lost", async () => {
    await show("/unsaved", { reports: [makeReport({ id: "u1", saveError: "disk full" })], changed: [] });
    expect(screen.getByRole("alert").textContent).toBe(
      "This report is not saved and is lost when the app closes. disk full",
    );
  });
});

describe("ReportsView analysis filter", () => {
  const report = (id: string, analysis: string, day: number) =>
    makeReport({ id, analysis, model: `model-${id}`, createdAt: `2026-12-${day}T10:00:00Z` });
  // newest first: the newest report of "bugs" is not the newest of all
  const mixed: ReportList = {
    reports: [report("s2", "slop", 21), report("b2", "bugs", 20), report("b1", "bugs", 19)],
    changed: ["c1"],
  };

  const filter = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Filter by analysis" });
  const choose = (value: string) => act(async () => fireEvent.change(filter(), { target: { value } }));
  // opens the picker; its trigger names the shown report
  const entries = async (trigger: RegExp) => {
    await act(async () => fireEvent.click(screen.getByRole("button", { name: trigger })));
    return screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent ?? "");
  };

  it("offers no filter for the reports of one analysis", async () => {
    await show("/one-analysis", both);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("selects the newest report of the chosen analysis and lists only its reports", async () => {
    await show("/filter", mixed);
    await choose("bugs");
    screen.getByText("model-b2");
    const listed = await entries(/^bugs ·/);
    expect(listed).toHaveLength(2);
    expect(listed.every((entry) => entry.startsWith("bugs ·"))).toBe(true);
  });

  it("shows a requested report of another analysis", async () => {
    mockCommands({ list_reports: () => mixed });
    await act(async () => {
      render(<Requesting repoRoot="/requested" requested="s2" />);
    });
    await choose("bugs");
    await click("request");
    screen.getByText("model-s2");
    expect(filter().value).toBe("");
  });

  it("drops the filter after the delete of its last report", async () => {
    // the store removes the report from the list, whatever the backend lists
    await show("/last", { reports: [report("s1", "slop", 21), report("b1", "bugs", 19), report("o1", "over", 18)], changed: [] });
    await choose("bugs");
    screen.getByText("model-b1");
    await click("Delete");
    await confirm();
    screen.getByText("model-s1");
    expect(filter().value).toBe("");
  });

  it("does not bring a filter back after a request outside it", async () => {
    mockCommands({ list_reports: () => mixed });
    await act(async () => {
      render(<Requesting repoRoot="/filter-ended" requested="s2" />);
    });
    await choose("bugs");
    await click("request");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^slop/ })));
    await act(async () => fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /^bugs .*19/ })));
    expect(filter().value).toBe("");
  });

  it("names the module and marks an outdated report in the picker", async () => {
    await show("/entries", { reports: [makeReport({ id: "r1", outdated: true })], changed: [] });
    const [entry] = await entries(/^slop ·/);
    expect(entry).toMatch(/· CoreOutdated$/);
  });
});
