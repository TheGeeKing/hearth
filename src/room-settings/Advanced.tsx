// The room's ID, its version, and moving to a newer one.
import { Show } from "solid-js";
import { copyAndSay } from "../lib/share";
import { showError } from "../lib/toast";
import { CopyIcon } from "../icons";
import RoomUpgradeSection from "../RoomUpgrade";
import type { RoomSettingsState } from "./state";

export default function Advanced(props: { s: RoomSettingsState }) {
  const label = () => (props.s.isSpace() ? "Space ID" : "Room ID");
  const copy = () => copyAndSay(props.s.id, `${label()} copied`).catch((e) => showError("Could not copy the ID", e));
  return (
    <>
      <div class="profile-field">
        <span class="profile-label">{label()}</span>
        <div class="room-id">
          <code>{props.s.id}</code>
          <button type="button" class="icon-button" title={`Copy the ${label()}`} onClick={copy}>
            <CopyIcon size={18} />
          </button>
        </div>
      </div>
      {/* After an upgrade the new room would not be a direct conversation any more. */}
      <Show when={!props.s.isDm()}>
        <RoomUpgradeSection roomId={props.s.id} noun={props.s.noun()} onUpgraded={props.s.onUpgraded} />
      </Show>
    </>
  );
}
