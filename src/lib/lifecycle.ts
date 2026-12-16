import { onSettled } from "solid-js";

/**
 * Setup that runs once the component has rendered and that may `await`
 * (typically `await listen(...)`). Register what must be undone with
 * `cleanup(fn)`: it runs when the component goes away, also when that happens
 * before the awaited work is done (a late registration then runs right away).
 *
 * A bare `onCleanup` after an `await` is lost: the component's owner is gone
 * by then, so the cleanup would never run.
 *
 * `gone()` says whether the component has gone away: check it after an `await`
 * before starting anything in the backend that its disposal has already closed.
 */
export function onSettledAsync(
  setup: (cleanup: (fn: () => void) => void, gone: () => boolean) => void | Promise<void>,
) {
  onSettled(() => {
    let gone = false;
    const pending: (() => void)[] = [];
    const cleanup = (fn: () => void) => {
      if (gone) fn();
      else pending.push(fn);
    };
    void setup(cleanup, () => gone);
    return () => {
      gone = true;
      for (const fn of pending.splice(0)) fn();
    };
  });
}
