import { createEffect, createSignal, onCleanup } from "solid-js";

/**
 * A value fetched from the backend, with its loading and error state kept as
 * plain reactive reads: `data()` is the last value that arrived (it stays while
 * a newer one loads), `data.loading` is true while a request is out, and
 * `data.error` is the reason the last request failed. Reading never throws.
 *
 * The app shows loading and failure inline, next to the data, which is why this
 * is not an async memo under `<Loading>`/`<Errored>`: those hold the whole
 * update until the data lands and send failures to a boundary.
 */
export type Query<T> = {
  (): T | undefined;
  readonly loading: boolean;
  readonly error: unknown;
};

export type QueryControls<T> = {
  /** Replace the value, e.g. with what a change command answered. */
  mutate: (value: T) => void;
  /** Ask again with the same input. Resolves when the answer is in; never rejects. */
  refetch: () => Promise<void>;
};

type Source<S> = () => S | false | null | undefined;

/** Fetch once, when created. */
export function createQuery<T>(fetcher: () => T | Promise<T>): [Query<T>, QueryControls<T>];
/** Fetch again whenever `source` changes; a falsy source means "nothing to ask yet". */
export function createQuery<T, S>(
  source: Source<S>,
  fetcher: (input: S) => T | Promise<T>,
): [Query<T>, QueryControls<T>];
export function createQuery<T, S>(
  a: Source<S> | (() => T | Promise<T>),
  b?: (input: S) => T | Promise<T>,
): [Query<T>, QueryControls<T>] {
  const source = (b ? a : () => true) as Source<S>;
  const fetcher = (b ?? a) as (input: S) => T | Promise<T>;

  const [value, setValue] = createSignal<T | undefined>(undefined);
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<{ reason: unknown } | null>(null);

  let request = 0;
  let input: S | undefined;
  let gone = false;
  onCleanup(() => {
    gone = true;
  });

  async function run(next: S) {
    const id = ++request;
    input = next;
    setLoading(true);
    setFailure(null);
    try {
      const result = await fetcher(next);
      if (gone || id !== request) return;
      setValue(() => result);
    } catch (reason) {
      if (gone || id !== request) return;
      setFailure({ reason });
    }
    setLoading(false);
  }

  createEffect(source, (next) => {
    if (next === false || next == null) {
      // Nothing to ask: drop any request still out.
      request++;
      setLoading(false);
      return;
    }
    void run(next as S);
  });

  const data = (() => value()) as Query<T>;
  Object.defineProperties(data, {
    loading: { get: loading },
    error: { get: () => failure()?.reason },
  });

  return [
    data,
    {
      mutate: (v) => setValue(() => v),
      refetch: async () => {
        if (input !== undefined) await run(input);
      },
    },
  ];
}
