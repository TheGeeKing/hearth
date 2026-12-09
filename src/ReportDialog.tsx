import { createSignal, Show } from "solid-js";
import { reportMessage, type EventItem } from "./lib/api";
import { userName } from "./lib/people";
import { Modal, useAction } from "./ui";

/** Report a message to the homeserver's administrators. */
export default function ReportDialog(props: {
  roomId: string;
  event: EventItem;
  onClose: () => void;
}) {
  const { busy, error, run } = useAction();
  const [reason, setReason] = createSignal("");
  const [sent, setSent] = createSignal(false);

  async function report() {
    await run(() => reportMessage(props.roomId, props.event.event_id!, reason()));
    if (!error()) setSent(true);
  }

  return (
    <Modal title="Report message" onClose={props.onClose}>
      <Show
        when={!sent()}
        fallback={
          <>
            <p class="muted">Thanks. The administrators of your homeserver will look at it.</p>
            <div class="modal-actions">
              <button onClick={props.onClose}>Close</button>
            </div>
          </>
        }
      >
        <p class="muted">
          The message from {userName(props.event.sender, props.event.sender_name)} is sent to your homeserver's administrators.
          It stays visible to everyone in the room.
        </p>
        <label class="profile-field">
          <span class="profile-label">Reason (optional)</span>
          <textarea
            rows={3}
            maxlength={500}
            value={reason()}
            onInput={(e) => setReason(e.currentTarget.value)}
            ref={(el) => queueMicrotask(() => el.focus())}
          />
        </label>
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <div class="modal-actions">
          <button class="link" onClick={() => props.onClose()} disabled={busy()}>
            Cancel
          </button>
          <button class="danger" onClick={report} disabled={busy()}>
            {busy() ? "Reporting…" : "Report"}
          </button>
        </div>
      </Show>
    </Modal>
  );
}
