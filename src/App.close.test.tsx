// Tests of the close guard in App.tsx: a pending agent prompt edit is saved before the window closes.
// A separate file, so the prompt drafts of lib/reports.ts do not reach other App tests.
import { emit } from "@tauri-apps/api/event";
import { mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { editPrompt } from "@/lib/reports";
import { callsOf, mockCommands, type CommandHandler } from "@/test/ipc";

async function startWithDraft(reportId: string, save: CommandHandler) {
  mockWindows("main");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const calls = mockCommands(
    {
      load_session: () => ({
        openRepos: [],
        settingsOpen: false,
        rightSidebar: { open: false, pane: "tasks" },
        tasks: [],
      }),
      get_settings: () => ({
        roles: { core: null, helper: null },
        configs: [],
        general: { aiCategoryNames: false },
        confirmations: { analysisRuns: true, removeRepo: true, regeneratePrompt: true },
      }),
      list_repos: () => ({ repos: [], categories: [] }),
      list_analyses: () => [],
      unwatch_repo: () => null,
      save_session: () => null,
      save_agent_prompt: save,
      "plugin:window|destroy": () => null,
    },
    { shouldMockEvents: true },
  );
  render(<App />);
  // lets the close listener subscribe
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  act(() => editPrompt({ repoRoot: "/repo", projectId: "app", reportId }, "edited prompt"));
  return {
    close: () => act(() => emit("tauri://close-requested")),
    destroyed: () => callsOf(calls, "plugin:window|destroy").length,
    saved: () => callsOf(calls, "save_agent_prompt").length,
  };
}

// The unlisten calls of the unmount end before the setup file removes the mocks.
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

const dialog = () => screen.queryByRole("dialog", { name: "Close without saving?" });
const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));

describe("App close guard", () => {
  it("saves a pending prompt edit and then closes", async () => {
    // the debounced save must not be lost with the window
    const app = await startWithDraft("saved", () => null);
    await app.close();
    await vi.waitFor(() => expect(app.destroyed()).toBe(1));
    expect(app.saved()).toBe(1);
    expect(dialog()).toBeNull();
  });

  it("keeps the window open when the edit cannot be saved, until the user closes anyway", async () => {
    const app = await startWithDraft("failing", () => Promise.reject("disk full"));
    await app.close();
    await screen.findByRole("dialog", { name: "Close without saving?" });
    expect(app.destroyed()).toBe(0);
    await click("Cancel");
    expect(dialog()).toBeNull();
    expect(app.destroyed()).toBe(0);
    await app.close();
    await screen.findByRole("dialog", { name: "Close without saving?" });
    await click("Close anyway");
    expect(app.destroyed()).toBe(1);
  });
});
