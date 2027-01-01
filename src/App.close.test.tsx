// Tests of the window close in App.tsx: it hides the window to the tray, or saves a pending agent prompt edit and exits.
// A separate file, so the prompt drafts of lib/reports.ts do not reach other App tests.
import { emit } from "@tauri-apps/api/event";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { editPrompt, flushPrompts } from "@/lib/reports";
import { saveSession } from "@/settingsApi";
import { startApp } from "@/test/app";
import { unmountBeforeMocksClear } from "@/test/dom";
import { makeSession, makeSettingsView } from "@/test/fixtures";
import { deferred, type CommandHandler } from "@/test/ipc";

interface Backend {
  hide: CommandHandler;
  save: CommandHandler;
  show?: CommandHandler;
  saveSession?: CommandHandler;
}

let diskRecovered = false; // lets the teardown save the edits a test left unsaved

async function startWithDraft(reportId: string, { hide, save, show = () => null, saveSession = () => null }: Backend) {
  diskRecovered = false;
  const { count } = await startApp(
    {
      load_session: () => makeSession(),
      get_settings: () => makeSettingsView(),
      list_repos: () => ({ repos: [], categories: [] }),
      save_session: saveSession,
      save_agent_prompt: (args) => (diskRecovered ? null : save(args)),
      hide_to_tray: hide,
      show_window: show,
      "plugin:window|destroy": () => null,
    },
    0,
  );
  act(() => editPrompt({ repoRoot: "/repo", projectId: "app", reportId }, "edited prompt"));
  return {
    // the wait lets the close listener end
    close: () =>
      act(async () => {
        await emit("tauri://close-requested");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }),
    destroyed: () => count("plugin:window|destroy"),
    saved: () => count("save_agent_prompt"),
    shown: () => count("show_window"),
  };
}

unmountBeforeMocksClear();

// The drafts are module state of lib/reports.ts: none may reach the next test.
afterEach(async () => {
  diskRecovered = true;
  await act(() => flushPrompts());
});

const dialog = () => screen.queryByRole("dialog", { name: "Exit without saving?" });
const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));

describe("App window close", () => {
  it("keeps the window when it hides to the tray, and exits when the backend asks for it", async () => {
    let hides = true;
    const app = await startWithDraft("hidden", { hide: () => hides, save: () => null });
    await app.close();
    expect(app.destroyed()).toBe(0);
    expect(dialog()).toBeNull();
    hides = false;
    await app.close();
    expect(app.destroyed()).toBe(1);
  });

  it("saves a pending prompt edit and then exits", async () => {
    // the debounced save must not be lost with the window
    const app = await startWithDraft("saved", { hide: () => false, save: () => null });
    await app.close();
    expect(app.destroyed()).toBe(1);
    expect(app.saved()).toBe(1);
    expect(app.shown()).toBe(0);
    expect(dialog()).toBeNull();
  });

  it("exits when the hide fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = await startWithDraft("rejected", { hide: () => Promise.reject("no window"), save: () => null });
    await app.close();
    expect(app.destroyed()).toBe(1);
    expect(app.saved()).toBe(1);
    expect(logged).toHaveBeenCalledWith("no window");
  });

  it("shows the window and the dialog when the edit cannot be saved, until the user exits anyway", async () => {
    const app = await startWithDraft("failing", { hide: () => false, save: () => Promise.reject("disk full") });
    await app.close();
    expect(dialog()).not.toBeNull();
    expect(app.shown()).toBe(1);
    expect(app.destroyed()).toBe(0);
    await click("Cancel");
    expect(dialog()).toBeNull();
    expect(app.destroyed()).toBe(0);
    await app.close();
    expect(dialog()).not.toBeNull();
    await click("Exit anyway");
    expect(app.destroyed()).toBe(1);
  });

  it("exits only after a queued session save ends", async () => {
    const pending = deferred<null>();
    const app = await startWithDraft("queued", { hide: () => false, save: () => null, saveSession: () => pending.promise });
    const saved = saveSession(makeSession());
    await app.close();
    expect(app.destroyed()).toBe(0);
    await act(async () => {
      pending.resolve(null);
      await saved;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(app.destroyed()).toBe(1);
  });

  it("shows the dialog also when the window cannot be shown", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = await startWithDraft("unshown", {
      hide: () => false,
      save: () => Promise.reject("disk full"),
      show: () => Promise.reject("no window"),
    });
    await app.close();
    expect(dialog()).not.toBeNull();
    expect(app.destroyed()).toBe(0);
    expect(logged).toHaveBeenCalledWith("no window");
  });
});
