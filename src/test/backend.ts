// A scriptable stand-in for the Rust side. A test registers handlers by
// command name; calling a command nobody registered fails the test loudly
// instead of hanging a component on a promise that never settles. Command and
// argument names are checked against the Rust source (see `contract.ts`), so a
// test cannot answer or call something the real backend would refuse.
import { check } from "./contract";
import { commandTable } from "./rust";

type Handler = (args: Record<string, unknown>) => unknown | Promise<unknown>;

// Kept on globalThis: tests that `vi.resetModules()` to get fresh app state
// re-evaluate this file too, and must still share one set of handlers.
const g = globalThis as unknown as {
  __hearthBackend?: {
    handlers: Map<string, Handler>;
    calls: { cmd: string; args: Record<string, unknown>; headers?: Record<string, string> }[];
    problems: string[];
  };
};
type Backend = NonNullable<typeof g.__hearthBackend>;
const state: Backend = (g.__hearthBackend ??= { handlers: new Map(), calls: [], problems: [] } as Backend);

export function resetBackend() {
  state.handlers.clear();
  state.calls.length = 0;
  state.problems.length = 0;
}

/** Calls the Rust side would have refused. Every test must leave this empty (see setup.ts). */
export const contractProblems = () => state.problems;

/** Fail for a command that is not on the Rust side: a typo, or a command that was renamed away. */
function known(cmd: string, where: string) {
  if (!commandTable()[cmd]) throw new Error(`${where}: ${cmd} is not a command of the Rust side`);
}

/** Register handlers: a function, or a plain value to always answer with. */
export function backend(commands: Record<string, Handler | unknown>) {
  for (const [cmd, h] of Object.entries(commands)) {
    known(cmd, "backend()");
    state.handlers.set(cmd, typeof h === "function" ? (h as Handler) : () => h);
  }
}

export async function invoke(
  cmd: string,
  args: Record<string, unknown> = {},
  options?: { headers?: Record<string, string> },
) {
  state.calls.push({ cmd, args, headers: options?.headers });
  const wrong = check(commandTable(), cmd, args);
  if (wrong.length) {
    state.problems.push(...wrong);
    throw new Error(`backend contract broken: ${wrong.join("; ")}`);
  }
  const h = state.handlers.get(cmd);
  if (!h) throw new Error(`unmocked backend command: ${cmd}`);
  return h(args);
}

// --- Events: what `listen()` subscribes to, fired by the test as the backend would.
type Listener = (e: { payload: unknown }) => void;
const listeners = ((g as unknown as { __hearthListeners?: Map<string, Set<Listener>> }).__hearthListeners ??= new Map());

export async function listen(name: string, cb: Listener) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name)!.add(cb);
  return () => listeners.get(name)?.delete(cb);
}

/** Deliver a backend event to everything listening for it. */
export function fire(name: string, payload: unknown) {
  for (const cb of [...(listeners.get(name) ?? [])]) cb({ payload });
}

export const listenerCount = (name: string) => listeners.get(name)?.size ?? 0;

export function resetListeners() {
  listeners.clear();
}

/** The arguments of every call to `cmd`, in order. */
export const callsTo = (cmd: string) => state.calls.filter((c) => c.cmd === cmd).map((c) => c.args);

/** The headers of every call to `cmd` that sent a raw body (`send_file_bytes`, `set_room_avatar`), in order, decoded. */
export const callHeaders = (cmd: string) =>
  state.calls
    .filter((c) => c.cmd === cmd)
    .map((c) => Object.fromEntries(Object.entries(c.headers ?? {}).map(([k, v]) => [k, decodeURIComponent(v)])));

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
