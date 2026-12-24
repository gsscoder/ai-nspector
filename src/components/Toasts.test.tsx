import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Toasts from "@/components/Toasts";
import { closeRepoOperations, runOperation, useOperations } from "@/lib/operations";

const meta = (name: string) => ({ title: name, repoRoot: "/repo", repoName: "repo", key: name });
const titles = () => renderHook(() => useOperations()).result.current.map((t) => t.title);

beforeEach(() => mockIPC(() => null));
afterEach(() => {
  act(() => closeRepoOperations("/repo"));
  cleanup();
});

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
