import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { onSettledAsync } from "./lib/lifecycle";
import { messageNav } from "./lib/messageNav";
import { listen } from "@tauri-apps/api/event";
import {
  closeThread,
  openThread,
  toggleReaction,
  type EventItem,
  type TimelineItem,
} from "./lib/api";
import { rememberEmoji } from "./lib/emoji";
import Composer, { ReadOnlyNotice } from "./Composer";
import DeleteDialog from "./DeleteDialog";
import { FloatingEmojiPicker } from "./Pickers";
import { applyDiffsPlain, type ListDiff } from "./lib/listDiff";
import { imagesIn } from "./ImageViewer";
import Message, { flashMessage, type MessageActions } from "./Message";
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
  /** Image viewer, profile card and jumping are the room's. */
  actions: MessageActions;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenStore: () => void;
}) {
  const [items, setItems] = createSignal<TimelineItem[]>([]);
  const [error, setError] = createSignal("");
  const [editing, setEditing] = createSignal<EventItem | null>(null);
  const [reactPicker, setReactPicker] = createSignal<{ ev: EventItem; anchor: DOMRect } | null>(
    null,
  );
  const [deleting, setDeleting] = createSignal<EventItem | null>(null);
  let scroller!: HTMLDivElement;

  // No reply or mark as unread here, and reactions/edits/deletions go to the thread's timeline.
  const actions = createMemo((): MessageActions => ({
    ...props.actions,
    threadId: props.threadId,
    onOpenImage: (media, id) => props.actions.onOpenImage(media, id, { images: () => imagesIn(items()) }),
    onReply: undefined,
    onDelete: (ev) => setDeleting(ev),
    onOpenThread: undefined,
    onMarkUnread: undefined,
    onEdit: (ev) => setEditing(ev),
    onReact: (ev, key) => {
      if (!ev.item_ref) return;
      if (!ev.reactions.some((r) => r.key === key && r.mine)) rememberEmoji(key);
      toggleReaction(props.roomId, ev.item_ref, key, props.threadId).catch((e) =>
        setError(String(e)),
      );
    },
    onPickReaction: (ev, anchor) => setReactPicker({ ev, anchor }),
    onJumpToEvent: (eventId) => {
      // The room's own timeline doesn't have the replies of a thread.
      const here = scroller.querySelector<HTMLElement>(`.message[data-event-id="${CSS.escape(eventId)}"]`);
      if (!here) return props.actions.onJumpToEvent(eventId);
      here.scrollIntoView({ behavior: "smooth", block: "center" });
      flashMessage(here);
    },
  }));

  function editLastOwnMessage() {
    const mine = events().filter((e) => e.is_own && e.can_edit);
    const last = mine[mine.length - 1];
    if (last) setEditing(last);
  }

  const events = () => items().filter((i): i is EventItem => i.type === "event");
  const replies = () => events().filter((e) => e.event_id !== props.threadId);

  onSettledAsync(async (cleanup, gone) => {
    cleanup(messageNav(scroller));
    const unlisten = await listen<ThreadUpdate>("thread-timeline", (e) => {
      if (e.payload.room_id !== props.roomId || e.payload.thread_id !== props.threadId) return;
      setItems((old) => applyDiffsPlain(old, e.payload.diffs));
    });
    cleanup(unlisten);
    // Closed already: opening it now would leave it open in the backend.
    if (gone()) return;
    try {
      await openThread(props.roomId, props.threadId);
    } catch (e) {
      setError(String(e));
    }
  });
  onCleanup(() => {
    closeThread().catch(() => {});
  });

  // Newest at the bottom: follow new replies.
  createEffect(
    () => items().length,
    () => {
      requestAnimationFrame(() => (scroller.scrollTop = scroller.scrollHeight));
    },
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

  return (
    <aside class="thread-panel" aria-label="Thread">
      <header class="thread-header">
        <span class="header-icon">
          <ThreadIcon size={20} />
        </span>
        <strong class="thread-title">Thread</strong>
        <button class="icon-button" title="Close thread" onClick={() => props.onClose()}>
          <CloseIcon size={18} />
        </button>
      </header>

      <div class="thread-scroll" ref={scroller}>
        <Show when={error()}>
          <p class="error small pad" onClick={() => setError("")} title="Click to dismiss">
            {error()}
          </p>
        </Show>
        <For each={events()}>
          {(ev, index) => (
            <>
              <Message
                event={ev}
                showSender={startsGroup(index())}
                actions={actions()}
                linkPreviews={false}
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
          <p class="muted small center pad">No replies yet.{props.actions.permissions().can_send ? " Send the first one to start the thread." : ""}</p>
        </Show>
      </div>

      <Show when={props.actions.permissions().can_send} fallback={<ReadOnlyNotice />}>
      <Composer
        roomId={props.roomId}
        threadId={props.threadId}
        placeholder="Reply in thread"
        replyTo={null}
        editing={editing()}
        onCancel={() => setEditing(null)}
        onResume={(to) => setEditing(to.editing)}
        onEditLast={editLastOwnMessage}
        onError={setError}
        onOpenSettings={props.onOpenSettings}
        onOpenStore={props.onOpenStore}
      />
      </Show>

      <Show when={deleting()}>
        {(ev) => (
          <DeleteDialog
            roomId={props.roomId}
            threadId={props.threadId}
            event={ev()}
            onClose={() => setDeleting(null)}
          />
        )}
      </Show>
      <Show when={reactPicker()}>
        {(r) => (
          <FloatingEmojiPicker
            anchor={r().anchor}
            onPick={(emoji) => {
              const ev = r().ev;
              setReactPicker(null);
              if (ev.item_ref)
                toggleReaction(props.roomId, ev.item_ref, emoji, props.threadId).catch((e) =>
                  setError(String(e)),
                );
            }}
            onClose={() => setReactPicker(null)}
          />
        )}
      </Show>
    </aside>
  );
}
