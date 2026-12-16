import { createSignal, Show } from "solid-js";
import { createRoom } from "../lib/api";
import { Modal, useAction } from "../ui";

export function NewRoomDialog(props: { onClose: () => void; onOpened: (roomId: string) => void }) {
  const [name, setName] = createSignal("");
  const [topic, setTopic] = createSignal("");
  const [isPublic, setPublic] = createSignal(false);
  const [encrypted, setEncrypted] = createSignal(true);
  const { busy, error, run } = useAction();

  async function submit() {
    const roomId = await run(() =>
      createRoom({
        name: name(),
        topic: topic().trim() || null,
        public: isPublic(),
        encrypted: encrypted(),
      }),
    );
    if (roomId) props.onOpened(roomId.room_id);
  }

  return (
    <Modal title="New room" onClose={props.onClose}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          placeholder="Room name"
          autofocus
          disabled={busy()}
        />
        <input
          value={topic()}
          onInput={(e) => setTopic(e.currentTarget.value)}
          placeholder="Topic (optional)"
          disabled={busy()}
        />
        <label class="check">
          <input
            type="checkbox"
            checked={isPublic()}
            onChange={(e) => {
              setPublic(e.currentTarget.checked);
              // Public rooms are usually unencrypted: anyone can join and read.
              setEncrypted(!e.currentTarget.checked);
            }}
          />
          Public: listed in the directory, anyone can join
        </label>
        <label class="check">
          <input
            type="checkbox"
            checked={encrypted()}
            onChange={(e) => setEncrypted(e.currentTarget.checked)}
          />
          End-to-end encrypted (can't be turned off later)
        </label>
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <div class="modal-actions">
          <button type="button" class="link" onClick={() => props.onClose()}>
            Cancel
          </button>
          <button type="submit" disabled={busy() || !name().trim()}>
            {busy() ? "Creating…" : "Create room"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
