// A small dot for a person who is online or away, to put on their avatar.
import { Show } from "solid-js";
import { presenceOf, watchPresence } from "./lib/presence";

export default function PresenceDot(props: { userId: string }) {
  watchPresence(() => [props.userId]);
  const state = () => presenceOf(props.userId)?.state;
  return (
    <Show when={state() === "online" || state() === "away"}>
      <span
        class="presence-dot"
        classList={{ away: state() === "away" }}
        title={state() === "online" ? "Online" : "Away"}
      />
    </Show>
  );
}
