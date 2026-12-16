import { createSignal, For, Show } from "solid-js";
import { inviteUser, type RoomSummary } from "../lib/api";
import { normalizeUserId } from "../lib/format";
import { roomName } from "../lib/people";
import { Modal, useAction } from "../ui";

export function InviteUserDialog(props: {
  room: RoomSummary;
  ownUserId: string;
  onClose: () => void;
}) {
  const [userId, setUserId] = createSignal("");
  const [sent, setSent] = createSignal<string[]>([]);
  const { busy, error, run } = useAction();

  async function submit() {
    const id = normalizeUserId(userId(), props.ownUserId);
    await run(() => inviteUser(props.room.room_id, id));
    if (!error()) {
      setSent([...sent(), id]);
      setUserId("");
    }
  }

  return (
    <Modal title={`Invite to ${roomName(props.room)}`} onClose={props.onClose}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={userId()}
          onInput={(e) => setUserId(e.currentTarget.value)}
          placeholder="@name:server.org"
          autocomplete="off"
          spellcheck="false"
          autofocus
          disabled={busy()}
        />
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <For each={sent()}>{(id) => <p class="small muted">✓ Invited {id}</p>}</For>
        <div class="modal-actions">
          <button type="button" class="link" onClick={() => props.onClose()}>
            Done
          </button>
          <button type="submit" disabled={busy() || !userId().trim()}>
            Invite
          </button>
        </div>
      </form>
    </Modal>
  );
}
