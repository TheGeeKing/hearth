// A scriptable stand-in for the Rust side. A test registers handlers by
// command name; calling a command nobody registered fails the test loudly
// instead of hanging a component on a promise that never settles.
type Handler = (args: Record<string, unknown>) => unknown | Promise<unknown>;

// Kept on globalThis: tests that `vi.resetModules()` to get fresh app state
// re-evaluate this file too, and must still share one set of handlers.
const g = globalThis as unknown as {
  __hearthBackend?: { handlers: Map<string, Handler>; calls: { cmd: string; args: Record<string, unknown> }[] };
};
type Backend = NonNullable<typeof g.__hearthBackend>;
const state: Backend = (g.__hearthBackend ??= { handlers: new Map(), calls: [] } as Backend);

export function resetBackend() {
  state.handlers.clear();
  state.calls.length = 0;
}

/** Register handlers: a function, or a plain value to always answer with. */
export function backend(commands: Record<string, Handler | unknown>) {
  for (const [cmd, h] of Object.entries(commands)) {
    state.handlers.set(cmd, typeof h === "function" ? (h as Handler) : () => h);
  }
}

export async function invoke(cmd: string, args: Record<string, unknown> = {}) {
  state.calls.push({ cmd, args });
  const h = state.handlers.get(cmd);
  if (!h) throw new Error(`unmocked backend command: ${cmd}`);
  return h(args);
}

/** The arguments of every call to `cmd`, in order. */
export const callsTo = (cmd: string) => state.calls.filter((c) => c.cmd === cmd).map((c) => c.args);

/** A promise settled from outside, to hold a command open mid-test. */
export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
