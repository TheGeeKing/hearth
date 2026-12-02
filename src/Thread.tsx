import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import {
  closeThread,
  openThread,
  sendThreadMessage,
  type EventItem,
  type TimelineItem,
} from "./lib/api";
import { applyDiffsPlain, type ListDiff } from "./lib/listDiff";
import Message, { type MessageActions } from "./Message";
import { CloseIcon, ThreadIcon } from "./icons";

type ThreadUpdate = { room_id: string; thread_id: string; diffs: ListDiff<TimelineItem>[] };

/** Same grouping rule as the main timeline: a new header after this gap. */
const GROUP_GAP_MS = 7 * 60 * 1000;

/**
 * The side panel of one thread: the root message, its replies and a box to
 * answer. Opening a message that has no replies yet is how a thread is created.
 */
export default function Thread(props: {
  roomId: string;
  /** Event ID of the thread root. */
  threadId: string;
  /** The root message, as shown in the room (for the header). */
  root: EventItem | null;
  actions: MessageActions;
  onClose: () => void;
}) {
  const [items, setItems] = createSignal<TimelineItem[]>([]);
  const [text, setText] = createSignal("");
  const [error, setError] = createSignal("");
  let scroller!: HTMLDivElement;
  let input!: HTMLTextAreaElement;

  const events = () => items().filter((i): i is EventItem => i.type === "event");
  const replies = () => events().filter((e) => e.event_id !== props.threadId);

  onMount(async () => {
    const unlisten = await listen<ThreadUpdate>("thread-timeline", (e) => {
      if (e.payload.room_id !== props.roomId || e.payload.thread_id !== props.threadId) return;
      setItems((old) => applyDiffsPlain(old, e.payload.diffs));
    });
    onCleanup(unlisten);
    try {
      await openThread(props.roomId, props.threadId);
    } catch (e) {
      setError(String(e));
    }
    input.focus();
  });
  onCleanup(() => {
    closeThread().catch(() => {});
  });

  // Newest at the bottom: follow new replies.
  createEffect(
    on(
      () => items().length,
      () => requestAnimationFrame(() => (scroller.scrollTop = scroller.scrollHeight)),
    ),
  );

  function startsGroup(index: number) {
    const list = events();
    const current = list[index];
    const previous = list[index - 1];
    if (!previous || previous.content.kind === "state") return true;
    return (
      previous.sender !== current.sender ||
      current.timestamp - previous.timestamp > GROUP_GAP_MS
    );
  }

  async function send() {
    const body = text().trim();
    if (!body) return;
    setText("");
    setError("");
    try {
      await sendThreadMessage(props.roomId, props.threadId, body);
    } catch (e) {
      setText(body);
      setError(String(e));
    }
  }

  return (
    <aside class="thread-panel" aria-label="Thread">
      <header class="thread-header">
        <span class="header-icon">
          <ThreadIcon size={20} />
        </span>
        <strong class="thread-title">Thread</strong>
        <button class="icon-button" title="Close thread" onClick={props.onClose}>
          <CloseIcon size={18} />
        </button>
      </header>

      <div class="thread-scroll" ref={scroller}>
        <Show when={error()}>
          <p class="error small pad">{error()}</p>
        </Show>
        <For each={events()}>
          {(ev, index) => (
            <>
              <Message
                event={ev}
                showSender={startsGroup(index())}
                actions={props.actions}
                linkPreviews={false}
                bare
              />
              <Show when={ev.event_id === props.threadId && replies().length > 0}>
                <div class="thread-divider">
                  <span>
                    {replies().length} {replies().length === 1 ? "reply" : "replies"}
                  </span>
                </div>
              </Show>
            </>
          )}
        </For>
        <Show when={events().length > 0 && replies().length === 0}>
          <p class="muted small center pad">No replies yet. Send the first one to start the thread.</p>
        </Show>
      </div>

      <div class="thread-composer">
        <textarea
          ref={input}
          rows={1}
          value={text()}
          placeholder="Reply in thread"
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void send();
            } else if (e.key === "Escape") {
              props.onClose();
            }
          }}
        />
      </div>
    </aside>
  );
}
