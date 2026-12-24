// Tests of the question before a new agent prompt replaces the edits of the user.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import AgentPromptPanel from "@/components/AgentPromptPanel";
import { ALL_CONFIRMATIONS, ConfirmationsContext } from "@/lib/confirmations";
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

  it("does not ask when the user turned the question off", async () => {
    const created = await regenerate(true, false);
    expect(created()).toBe(1);
  });

  it("does not ask for a prompt without edits", async () => {
    const created = await regenerate(false, true);
    expect(created()).toBe(1);
  });
});
