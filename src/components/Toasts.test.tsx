import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { mockIPC } from "@tauri-apps/api/mocks";
import { beforeEach, expect, it, vi } from "vitest";
import Toasts from "@/components/Toasts";
import { runOperation, useOperations } from "@/lib/operations";
import { REPORT_RUN } from "@/lib/reports";
import { makeReport } from "@/test/fixtures";

const meta = (name: string) => ({ title: name, repoRoot: "/repo", repoName: "repo", key: name });
const titles = () => renderHook(() => useOperations()).result.current.map((t) => t.title);

beforeEach(() => mockIPC(() => null));

it("cancels the newest waiting analysis, then points to the next one", async () => {
  render(<Toasts onOpenTask={() => {}} />);
  const call = vi.fn(async () => "never");
  let newest: Promise<string | null> = Promise.resolve("unset");
  await act(async () => {
    void runOperation(meta("older"), call, { onCreateOverview: () => {} });
    newest = runOperation(meta("newest"), call, { onCreateOverview: () => {} });
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel analysis" })));
  await expect(newest).resolves.toBeNull();
  expect(titles()).toEqual(["older"]);

  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel analysis" })));
  expect(titles()).toEqual([]);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel analysis" })).toBeNull());
  expect(call).not.toHaveBeenCalled();
});

it("shows the error of a failed run and of a run with failed parts", async () => {
  render(<Toasts onOpenTask={() => {}} />);
  await act(async () => {
    await runOperation(meta("thrown"), () => Promise.reject("HTTP 401"));
    await runOperation(meta("partial"), async () => "report", { failure: () => "no API key" });
  });
  expect(screen.getByText("thrown failed")).toBeTruthy();
  expect(screen.getByText("HTTP 401")).toBeTruthy();
  expect(screen.getByText("partial failed")).toBeTruthy();
  expect(screen.getByText("no API key")).toBeTruthy();
});

const cleanModules = [
  { moduleId: "core", moduleName: "Core", status: "nothingFound" as const, text: "", error: null, paths: [] },
];

it("shows a notice with the task title for a run without findings", async () => {
  render(<Toasts onOpenTask={() => {}} />);
  await act(async () => {
    await runOperation(meta("clean"), async () => makeReport({ id: "r1", modules: cleanModules }), REPORT_RUN);
  });
  expect(screen.getByText("No findings")).toBeTruthy();
  expect(screen.getByText("clean")).toBeTruthy();
});

it("shows no notice for a cancelled run without findings", async () => {
  render(<Toasts onOpenTask={() => {}} />);
  const report = makeReport({ id: "r1", cancelled: true, modules: cleanModules });
  await act(async () => {
    await runOperation(meta("stopped"), async () => report, REPORT_RUN);
  });
  expect(screen.queryByText("No findings")).toBeNull();
  expect(screen.queryByText("stopped")).toBeNull();
});
