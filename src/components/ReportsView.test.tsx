// Tests of ReportsView.tsx: the deletion of a report and the reports that cannot show as usual.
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
