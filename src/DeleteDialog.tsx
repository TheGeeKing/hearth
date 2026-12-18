import { Show } from "solid-js";
import { deleteMessage, type EventItem } from "./lib/api";
import { displayName } from "./Message";
import { Modal, useAction } from "./ui";

export default function DeleteDialog(props: {
  roomId: string;
  /** Set for a message inside a thread. */
  threadId?: string;
  event: EventItem;
  onClose: () => void;
}) {
  const { busy, error, run } = useAction();

  async function remove() {
    await run(() => deleteMessage(props.roomId, props.event.item_ref!, props.threadId ?? null));
    if (!error()) props.onClose();
  }

  return (
    <Modal title="Delete message?" onClose={props.onClose}>
      <p class="muted">
        {props.event.send_state === "failed"
          ? "It was never sent: nobody else has seen it."
          : props.event.is_own
          ? "It will be removed for everyone in the room."
          : `This message from ${displayName(props.event)} will be removed for everyone in the room.`}
      </p>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onClose()} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={remove} disabled={busy()}>
          {busy() ? "Deleting…" : "Delete"}
        </button>
      </div>
    </Modal>
  );
}
