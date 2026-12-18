import { mockIPC, type MockIPCOptions } from "@tauri-apps/api/mocks";

export type CommandHandler = (args: unknown) => unknown;

export interface IpcCall {
  cmd: string;
  args: unknown;
}

// Mocks the backend with the given commands only. Any other command throws, so no test can reach a command that
// calls an LLM (generate_*, start_*_analysis, create_agent_prompt, test_connection, name_category).
// Returns every call in order, the refused ones included.
export function mockCommands(handlers: Partial<Record<string, CommandHandler>>, options?: MockIPCOptions): IpcCall[] {
  const calls: IpcCall[] = [];
  mockIPC((cmd, args) => {
    calls.push({ cmd, args });
    const handler = handlers[cmd];
    if (handler === undefined) throw new Error(`unmocked command: ${cmd}`);
    return handler(args);
  }, options);
  return calls;
}

export const callsOf = (calls: IpcCall[], cmd: string) => calls.filter((c) => c.cmd === cmd);

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Answers each call with the next queued promise; a call past the queue fails the test loudly.
export function queued<T>(answers: Deferred<T>[]): CommandHandler {
  const pending = [...answers];
  return () => {
    const next = pending.shift();
    if (next === undefined) throw new Error("no queued answer left");
    return next.promise;
  };
}
