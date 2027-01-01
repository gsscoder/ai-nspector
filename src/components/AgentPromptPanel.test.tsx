// Tests of AgentPromptPanel.tsx: the question before a new prompt replaces the edits, and the lock of a pending task.
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import AgentPromptPanel from "@/components/AgentPromptPanel";
import { ALL_CONFIRMATIONS, ConfirmationsContext } from "@/lib/confirmations";
import { removeOperation, runOperation, useOperations } from "@/lib/operations";
import { agentPromptKey } from "@/lib/reports";
import { makeReport } from "@/test/fixtures";
import { callsOf, mockCommands } from "@/test/ipc";

async function regenerate(agentPromptEdited: boolean, regeneratePrompt: boolean) {
  const calls = mockCommands({ create_agent_prompt: () => "new prompt" });
  render(
    <ConfirmationsContext.Provider
      value={{ confirmations: { ...ALL_CONFIRMATIONS, regeneratePrompt }, setConfirmation: () => {} }}
    >
      <AgentPromptPanel
        repoRoot="/repo"
        report={makeReport({ id: "r1", agentPrompt: "my prompt", agentPromptEdited })}
        task={{ repoRoot: "/repo", repoName: "repo", title: "Agent prompt" }}
      />
    </ConfirmationsContext.Provider>,
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Regenerate" })));
  return () => callsOf(calls, "create_agent_prompt").length;
}

describe("AgentPromptPanel regenerate", () => {
  it("asks before it replaces an edited prompt", async () => {
    const created = await regenerate(true, true);
    screen.getByRole("dialog", { name: "Regenerate the agent prompt?" });
    expect(created()).toBe(0);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Regenerate" })));
    expect(created()).toBe(1);
  });

  it.each([
    { name: "when the user turned the question off", edited: true, ask: false },
    { name: "for a prompt without edits", edited: false, ask: true },
  ])("does not ask $name", async ({ edited, ask }) => {
    const created = await regenerate(edited, ask);
    expect(created()).toBe(1);
  });
});

describe("AgentPromptPanel pending task", () => {
  // A repo root per test: the tasks are module state.
  const meta = (repoRoot: string) => ({
    repoRoot,
    repoName: "repo",
    title: "Agent prompt",
    key: agentPromptKey({ repoRoot, projectId: "app", reportId: "r1" }),
  });
  const never = () => new Promise<string>(() => {});

  function openEditor(repoRoot: string) {
    const tasks = renderHook(() => useOperations());
    render(
      <AgentPromptPanel
        repoRoot={repoRoot}
        report={makeReport({ id: "r1", projectId: "app", agentPrompt: "my prompt" })}
        task={{ repoRoot, repoName: "repo", title: "Agent prompt" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    screen.getByRole("textbox", { name: "Agent prompt" });
    return () => tasks.result.current.filter((t) => t.repoRoot === repoRoot);
  }

  function expectLocked() {
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Edit" }).disabled).toBe(true);
    expect(screen.queryByRole("textbox")).toBeNull();
  }

  it("locks the editor while the create task waits for the overview", () => {
    // the task will replace the prompt, so an edit made now would be lost
    const tasks = openEditor("/waiting-prompt");
    act(() => void runOperation(meta("/waiting-prompt"), never, { onCreateOverview: () => {} }));
    expect(tasks().map((t) => t.state.kind)).toEqual(["waiting"]);
    expectLocked();
    act(() => removeOperation(tasks()[0].id));
  });

  it("locks the editor while the create task is queued", () => {
    // removing the running task leaves the queued one alone until the removed call returns
    const tasks = openEditor("/queued-prompt");
    act(() => {
      void runOperation(meta("/queued-prompt"), never);
      void runOperation(meta("/queued-prompt"), never);
    });
    act(() => removeOperation(tasks()[1].id)); // newest first: index 1 is the running task
    expect(tasks().map((t) => t.state.kind)).toEqual(["queued"]);
    expectLocked();
    act(() => removeOperation(tasks()[0].id));
  });
});
