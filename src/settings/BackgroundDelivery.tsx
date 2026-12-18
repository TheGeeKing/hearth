import { createSignal, For, onCleanup, Show } from "solid-js";
import { disablePush, enablePush, pushStatus } from "../lib/api";
import { Async, Toggle, useAction } from "../ui";

/** Android: get messages while Hearth is closed, through a UnifiedPush app. */
export default function BackgroundDelivery() {
  const [status, setStatus] = createSignal(pushStatus);
  const [chosen, setChosen] = createSignal("");
  const { error, run } = useAction();

  /** The push app answers some time after we sign up: ask until it has, for a minute. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  function refreshSoon(left = 24) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const s = await pushStatus();
      setStatus(s);
      if (s.distributor && !s.ready && !s.error && left > 1) refreshSoon(left - 1);
    }, 2500);
  }

  return (
    <Async loading={<p class="muted">Loadingâ€¦</p>} failed="Could not load the push settings">
      <Show when={status()}>
        {(s) => (
          <>
            <Show when={s().distributors.length > 1 && !s().distributor}>
              <label class="field">
                <span class="muted small">Push app to use</span>
                <select value={chosen()} onChange={(e) => setChosen(e.currentTarget.value)}>
                  <option value="">{s().distributors[0]}</option>
                  <For each={s().distributors.slice(1)}>{(d) => <option value={d}>{d}</option>}</For>
                </select>
              </label>
            </Show>
            <Toggle
              title="Get messages while Hearth is closed"
              description={
                s().distributors.length === 0 && !s().distributor
                  ? "Needs a UnifiedPush app such as ntfy: install one, then turn this on. Android then wakes Hearth for new messages, with no permanent notification. Notifications only say there is something new; the sender and text stay private, and the UnifiedPush project's public gateway only sees room and event ids."
                  : s().distributor && !s().ready
                    ? `Waiting for ${s().distributor}â€¦`
                    : s().ready
                      ? `On, through ${s().distributor}. Notifications only say there is something new.`
                      : "Android wakes Hearth for new messages, with no permanent notification. Notifications only say there is something new; the sender and text stay private."
              }
              checked={!!s().distributor}
              onChange={(on) =>
                run(async () => {
                  if (on) await enablePush(chosen() || undefined);
                  else await disablePush();
                  setStatus(await pushStatus());
                  refreshSoon();
                })
              }
            />
            <Show when={s().error}>
              <p class="error small">Push problem: {s().error}</p>
            </Show>
            <Show when={error()}>
              <p class="error small">{error()}</p>
            </Show>
          </>
        )}
      </Show>
    </Async>
  );
}
