// "View source": a message's raw event. The dialog is mounted once (in Chat);
// any message opens it with `openSource`.
import { createSignal, Show } from "solid-js";
import { createQuery } from "./lib/query";
import { eventSource } from "./lib/api";
import { Modal } from "./ui";

type Target = { roomId: string; eventId: string; threadId: string | null };

const [target, setTarget] = createSignal<Target | null>(null);

export const closeSource = () => setTarget(null);

export function openSource(roomId: string, eventId: string, threadId: string | null = null) {
  setTarget({ roomId, eventId, threadId });
}

export default function ViewSourceDialog() {
  return (
    <Show when={target()} keyed>
      {(t) => <Source target={t} onClose={closeSource} />}
    </Show>
  );
}

function Source(props: { target: Target; onClose: () => void }) {
  const [source] = createQuery(() =>
    eventSource(props.target.roomId, props.target.eventId, props.target.threadId),
  );
  const [copied, setCopied] = createSignal(false);
  const [showEdit, setShowEdit] = createSignal(false);
  const text = () => {
    const s = source();
    return s ? (showEdit() && s.edit ? s.edit : s.original) : "";
  };

  async function copy() {
    try {
      await navigator.clipboard.writeText(text());
      setCopied(true);
    } catch {
      // The clipboard can be unavailable; the text stays selectable.
    }
  }

  return (
    <Modal title="Event source" onClose={props.onClose}>
      <Show when={source.error}>
        <p class="error small">{String(source.error)}</p>
      </Show>
      <Show when={source.loading}>
        <p class="muted">Loading…</p>
      </Show>
      <Show when={source()}>
        {(s) => (
          <>
            <Show when={s().edit}>
              <div class="row">
                <button type="button" class="link small" onClick={() => setShowEdit(false)} disabled={!showEdit()}>
                  Original
                </button>
                <button type="button" class="link small" onClick={() => setShowEdit(true)} disabled={showEdit()}>
                  Latest edit
                </button>
              </div>
            </Show>
            <pre class="event-source">{text()}</pre>
          </>
        )}
      </Show>
      <div class="modal-actions">
        <button type="button" class="link" onClick={props.onClose}>
          Close
        </button>
        <button type="button" onClick={copy} disabled={!source()}>
          {copied() ? "Copied" : "Copy"}
        </button>
      </div>
    </Modal>
  );
}
