import { afterEach, describe, expect, it, vi } from "vitest";
import { settingsSettled } from "@/lib/settingsQueue";
import { saveSession } from "@/settingsApi";
import { makeSession } from "@/test/fixtures";
import { deferred, mockCommands, queued } from "@/test/ipc";

const SETTLE_TIMEOUT_MS = 5000;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// the queue is module state: a test must settle every call it makes
describe("settings queue", () => {
  afterEach(() => settingsSettled());

  it("starts a save only after the previous one settles", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const calls = mockCommands({ save_session: queued([first, second]) });

    const older = saveSession(makeSession({ settingsOpen: false }));
    const newer = saveSession(makeSession({ settingsOpen: true }));
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toMatchObject({ ui: { settingsOpen: false } });

    first.resolve();
    await older;
    await tick();
    expect(calls[1]?.args).toMatchObject({ ui: { settingsOpen: true } });
    second.resolve();
    await newer;
  });

  it("runs the next save after a rejected one, and the caller gets the rejection", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const calls = mockCommands({ save_session: queued([first, second]) });

    const failed = saveSession(makeSession());
    const next = saveSession(makeSession());
    first.reject("disk full");
    second.resolve();

    await expect(failed).rejects.toBe("disk full");
    await next;
    expect(calls).toHaveLength(2);
  });

  it("settles after the timeout when a call hangs", async () => {
    vi.useFakeTimers();
    const hung = deferred<void>();
    mockCommands({ save_session: () => hung.promise });
    const save = saveSession(makeSession());

    let settled = false;
    void settingsSettled().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(SETTLE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);

    hung.resolve();
    await save;
  });
});
