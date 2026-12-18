// Forward a message to another room: the dialog is mounted once (in Chat),
// and any message opens it with `openForward`.
import { createMemo, createSignal, For, Show } from "solid-js";
import { forwardMessage, type EventItem, type RoomSummary } from "./lib/api";
import { roomName } from "./lib/people";
import { Modal, useAction } from "./ui";

type Source = { roomId: string; threadId: string | null; event: EventItem };

const [source, setSource] = createSignal<Source | null>(null);

/** Message kinds that can be sent again as they are. */
export const FORWARDABLE_KINDS = ["text", "notice", "emote", "image", "video", "audio", "file"];

export const closeForward = () => setSource(null);

export function openForward(roomId: string, event: EventItem, threadId: string | null = null) {
  setSource({ roomId, threadId, event });
}

export default function ForwardDialog(props: { rooms: RoomSummary[] }) {
  return (
    <Show when={source()} keyed>
      {(s) => <Picker source={s} rooms={props.rooms} onClose={() => setSource(null)} />}
    </Show>
  );
}

function Picker(props: { source: Source; rooms: RoomSummary[]; onClose: () => void }) {
  const [query, setQuery] = createSignal("");
  const [sent, setSent] = createSignal<Set<string>>(new Set());
  const [sendingTo, setSendingTo] = createSignal<string | null>(null);
  const { error, run } = useAction();

  const candidates = createMemo(() => {
    const q = query().trim().toLowerCase();
    return props.rooms
      .filter((r) => !r.is_invite && !r.is_knocked && !r.is_space)
      .filter((r) => !q || roomName(r).toLowerCase().includes(q))
      .sort((a, b) => (b.last_activity ?? 0) - (a.last_activity ?? 0));
  });

  async function send(room: RoomSummary) {
    setSendingTo(room.room_id);
    const ok = await run(async () => {
      await forwardMessage(
        props.source.roomId,
        props.source.event.event_id!,
        props.source.threadId,
        room.room_id,
      );
      return true;
    });
    setSendingTo(null);
    if (ok) setSent(new Set([...sent(), room.room_id]));
  }

  return (
    <Modal title="Forward message" onClose={props.onClose}>
      <p class="muted forward-preview">
        {props.source.event.content.body || props.source.event.content.media?.filename || "(attachment)"}
      </p>
      <input
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
        placeholder="Search rooms and people"
        autocomplete="off"
        spellcheck="false"
        ref={(el) => queueMicrotask(() => el.focus())}
      />
      <div class="forward-list">
        <For each={candidates()} fallback={<p class="muted small pad">No room found.</p>}>
          {(room) => (
            <div class="forward-row">
              <span class="forward-name">
                {room.is_dm ? "@" : "#"} {roomName(room)}
              </span>
              <button
                onClick={() => send(room)}
                disabled={sendingTo() !== null || sent().has(room.room_id)}
              >
                {sent().has(room.room_id)
                  ? "Sent"
                  : sendingTo() === room.room_id
                    ? "Sending…"
                    : "Send"}
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onClose()}>
          Done
        </button>
      </div>
    </Modal>
  );
}
