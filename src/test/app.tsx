// Starts the whole app on a mocked backend, for the tests of App.tsx.
import { mockWindows } from "@tauri-apps/api/mocks";
import { act, render, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import App from "@/App";
import { stubResizeObserver } from "@/test/dom";
import { makeProject, makeRepo, makeSession } from "@/test/fixtures";
import { callsOf, mockCommands, type CommandHandler } from "@/test/ipc";

export const repoWith = (files: string[]) =>
  makeRepo({ projects: [makeProject("package.json", { name: "app", root: "", files })] });

// The session part of one open repo on its project.
export const onRepo = { openRepos: [{ path: "/repo", projectId: "package.json" }], activeRepo: "/repo" };

// `watched` is the number of repos that the session makes the app watch.
export async function startApp(handlers: Partial<Record<string, CommandHandler>> = {}, watched = 1) {
  mockWindows("main");
  stubResizeObserver();
  const calls = mockCommands(
    {
      load_session: () => makeSession(onRepo),
      open_repo: () => repoWith(["a.ts"]),
      git_state: () => null,
      watch_repo: () => null,
      unwatch_repo: () => null,
      load_overview: () => ({ kind: "missing" }),
      load_modules: () => null,
      list_analyses: () => [],
      list_reports: () => ({ reports: [], changed: [] }),
      ...handlers,
    },
    { shouldMockEvents: true },
  );
  render(<App />);
  await waitFor(() => expect(callsOf(calls, "watch_repo")).toHaveLength(watched));
  // lets the startup requests end and the listeners subscribe
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  const count = (cmd: string) => callsOf(calls, cmd).length;
  return { calls, count };
}
