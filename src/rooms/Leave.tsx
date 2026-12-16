import { Show } from "solid-js";
import { leaveRoom, type RoomSummary } from "../lib/api";
import { roomName } from "../lib/people";
import { Modal, useAction } from "../ui";

export function LeaveRoomDialog(props: {
  room: RoomSummary;
  onClose: () => void;
  onLeft: () => void;
}) {
  const { busy, error, run } = useAction();

  async function leave() {
    await run(() => leaveRoom(props.room.room_id));
    if (!error()) props.onLeft();
  }

  return (
    <Modal title={`Leave ${roomName(props.room)}?`} onClose={props.onClose}>
      <p class="muted">
        {props.room.is_dm
          ? "You'll leave this conversation. You can be invited again later."
          : "If the room is private, you'll need a new invite to rejoin."}
      </p>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onClose()} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={leave} disabled={busy()}>
          {busy() ? "Leaving…" : "Leave"}
        </button>
      </div>
    </Modal>
  );
}
