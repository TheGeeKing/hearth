import { createSignal, onSettled, Show, untrack } from "solid-js";
import { leaveInfo, leaveRoom, type RoomSummary } from "../lib/api";
import { roomName } from "../lib/people";
import { Modal, useAction } from "../ui";

/** How long leaving waits to know whether to warn. It must stay possible when the server doesn't answer. */
const CHECK_MS = 3_000;

export function LeaveRoomDialog(props: {
  room: RoomSummary;
  onClose: () => void;
  onLeft: () => void;
}) {
  const { busy, error, run } = useAction();
  // In a conversation, or alone, there is nobody to leave without an admin.
  const matters = untrack(() => !props.room.is_dm && !props.room.is_empty);
  const [checking, setChecking] = createSignal(matters);
  const [lastAdmin, setLastAdmin] = createSignal(false);

  onSettled(() => {
    if (!matters) return;
    const timer = setTimeout(() => setChecking(false), CHECK_MS);
    leaveInfo(props.room.room_id)
      .then((info) => setLastAdmin(info.last_admin))
      .catch((e) => console.warn("could not check who stays in the room", e))
      .finally(() => setChecking(false));
    return () => clearTimeout(timer);
  });

  const consequence = () => {
    if (props.room.is_dm) return "You'll leave this conversation. You can be invited again later.";
    if (props.room.is_space) return "You stay in its rooms. If the space is private, you'll need a new invite to rejoin.";
    if (props.room.is_empty) return "Nobody else is here. Once you leave, you may not be able to come back.";
    return "If the room is private, you'll need a new invite to rejoin.";
  };

  async function leave() {
    await run(() => leaveRoom(props.room.room_id));
    if (!error()) props.onLeft();
  }

  return (
    <Modal title={`Leave ${roomName(props.room)}?`} onClose={props.onClose}>
      <p class="muted">{consequence()}</p>
      <Show when={lastAdmin()}>
        <p class="notice" role="alert">
          You are the only admin here. Once you leave, nobody can manage this {props.room.is_space ? "space" : "room"}{" "}
          any more. Make someone else an admin first.
        </p>
      </Show>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onClose()} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={leave} disabled={busy() || checking()}>
          {busy() ? "Leaving…" : lastAdmin() ? "Leave anyway" : "Leave"}
        </button>
      </div>
    </Modal>
  );
}
