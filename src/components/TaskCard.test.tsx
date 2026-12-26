// Tests of the Cancel button of TaskCard.tsx: only a running task has a backend operation to cancel.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { callsOf, deferred, mockCommands } from "@/test/ipc";

// The tasks are module state, so each test loads the modules again.
async function load() {
  vi.resetModules();
  const operations = await import("@/lib/operations");
  const { default: TaskCard } = await import("@/components/TaskCard");
  function Cards() {
    return (
      <ul>
        {operations.useOperations().map((task) => (
          <TaskCard key={task.id} task={task} now={0} onOpen={() => {}} paneShown={{ current: false }} />
        ))}
      </ul>
    );
  }
  const calls = mockCommands({ cancel_operation: () => null });
  render(<Cards />);
  const meta = (title: string) => ({ title, repoRoot: "/repo", repoName: "repo", key: "k" });
  return { operations, calls, meta };
}

const cancelButtons = () => screen.getAllByRole("button", { name: "Cancel" });

describe("TaskCard cancel", () => {
  it("cancels the backend operation of a running task", async () => {
    const { operations, calls, meta } = await load();
    let opId: number | undefined;
    act(() => {
      void operations.runOperation(meta("first"), (id) => {
        opId = id;
        return deferred<null>().promise;
      });
    });
    fireEvent.click(cancelButtons()[0]);
    expect(callsOf(calls, "cancel_operation").map((c) => c.args)).toEqual([{ opId }]);
    // the card stays until the backend answers
    screen.getByText("first");
  });

  it.each(["queued", "waiting"])("removes a %s task without a backend call", async (state) => {
    const { operations, calls, meta } = await load();
    const call = vi.fn(async () => null);
    let result: Promise<null> | undefined;
    act(() => {
      if (state === "queued") void operations.runOperation(meta("first"), () => deferred<null>().promise);
      result = operations.runOperation(meta("second"), call, state === "waiting" ? { onCreateOverview: () => {} } : {});
    });
    // newest first
    fireEvent.click(cancelButtons()[0]);
    expect(screen.queryByText("second")).toBeNull();
    await expect(result).resolves.toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect(callsOf(calls, "cancel_operation")).toHaveLength(0);
  });
});
