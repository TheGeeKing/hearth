import { createSignal, Show } from "solid-js";
import { startDm } from "../lib/api";
import { normalizeUserId } from "../lib/format";
import { Modal, useAction } from "../ui";

export function StartChatDialog(props: {
  ownUserId: string;
  onClose: () => void;
  onOpened: (roomId: string) => void;
}) {
  const [userId, setUserId] = createSignal("");
  const { busy, error, run } = useAction();

  async function submit() {
    const roomId = await run(() => startDm(normalizeUserId(userId(), props.ownUserId)));
    if (roomId) props.onOpened(roomId);
  }

  return (
    <Modal title="Start a chat" onClose={props.onClose}>
      <p class="muted">Enter the person's Matrix ID. The chat is end-to-end encrypted.</p>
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
        <div class="modal-actions">
          <button type="button" class="link" onClick={() => props.onClose()}>
            Cancel
          </button>
          <button type="submit" disabled={busy() || !userId().trim()}>
            {busy() ? "Starting…" : "Start chat"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
