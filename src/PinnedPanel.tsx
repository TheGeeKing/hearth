import { For, Show } from "solid-js";
import { createQuery } from "./lib/query";
import { pinnedMessages } from "./lib/api";
import { userName } from "./lib/people";
import { formatStamp } from "./lib/format";
import { CloseIcon, PinIcon } from "./icons";

/**
 * The side panel listing a room's pinned messages. Clicking one jumps to it
 * in the timeline (when it is loaded).
 */
export default function PinnedPanel(props: {
  roomId: string;
  /** Event IDs of the pinned messages: the list reloads when they change. */
  pinned: string[];
  canUnpin: boolean;
  onJump: (eventId: string) => void;
  onUnpin: (eventId: string) => void;
  onClose: () => void;
}) {
  const [messages] = createQuery(
    () => [props.roomId, props.pinned.join(",")] as const,
    ([roomId]) => pinnedMessages(roomId),
  );
  // The previous list stays visible while a changed one loads.
  const list = () => messages() ?? [];
  return (
    <aside class="thread-panel" aria-label="Pinned messages">
      <header class="thread-header">
        <span class="header-icon">
          <PinIcon size={20} />
        </span>
        <strong class="thread-title">Pinned messages</strong>
        <button class="icon-button" title="Close" onClick={props.onClose}>
          <CloseIcon />
        </button>
      </header>
      <div class="thread-scroll">
        <Show when={messages.error}>
          <p class="error small pad">Couldn't load the pinned messages.</p>
        </Show>
        <Show when={!messages.loading && list().length === 0 && !messages.error}>
          <p class="muted small center pad">No pinned messages in this room yet.</p>
        </Show>
        <For each={list()}>
          {(m) => (
            <div class="pinned-item">
              <button class="pinned-jump" onClick={() => props.onJump(m.event_id)}>
                <span class="pinned-meta">
                  <strong>{m.sender ? userName(m.sender, m.sender_name) : "Unknown"}</strong>
                  <Show when={m.timestamp}>
                    <time class="muted small">{formatStamp(m.timestamp!)}</time>
                  </Show>
                </span>
                <span class={["pinned-body", { muted: m.body === null }]}>
                  {m.body ?? "Message unavailable"}
                </span>
              </button>
              <Show when={props.canUnpin}>
                <button
                  class="icon-button pinned-unpin"
                  title="Unpin"
                  onClick={() => props.onUnpin(m.event_id)}
                >
                  <CloseIcon size={16} />
                </button>
              </Show>
            </div>
          )}
        </For>
      </div>
    </aside>
  );
}
