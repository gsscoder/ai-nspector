// The commands of the settings file run one at a time, in call order: the backend does not keep the order, and an
// older session must not overwrite a newer one. A queued unit is one invoke, so it cannot wait for another one.
import { invoke, type InvokeArgs } from "@tauri-apps/api/core";

const SETTLE_TIMEOUT_MS = 5000;

let tail: Promise<unknown> = Promise.resolve(); // never rejects

export function invokeSettings<T>(command: string, args?: InvokeArgs): Promise<T> {
  const result = tail.then(() => invoke<T>(command, args));
  tail = result.catch(() => {});
  return result;
}

// Resolves when every call made so far has settled, or after a timeout: the app exit must not wait forever.
export function settingsSettled(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, SETTLE_TIMEOUT_MS);
    void tail.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
