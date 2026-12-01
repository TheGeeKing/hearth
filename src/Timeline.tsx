import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { createStore } from "solid-js/store";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  deleteMessage,
  markRead,
  mediaUrl,
  openRoom,
  paginateBack,
  saveMedia,
  sendFiles,
  toggleReaction,
  type EventItem,
  type Media,
  type RoomSummary,
  type TimelineItem,
} from "./lib/api";
import { applyDiffs, type ListDiff } from "./lib/listDiff";
import { formatDay } from "./lib/format";
import Composer from "./Composer";
import Message, { type MessageActions } from "./Message";
import { Modal, useAction } from "./ui";

type TimelineUpdate = { room_id: string; diffs: ListDiff<TimelineItem>[] };

/** How close to the top (px) before older messages are loaded. */
const LOAD_OLDER_THRESHOLD = 300;

export default function Timeline(props: {
  room: RoomSummary;
  onInvite: () => void;
  onLeave: () => void;
}) {
  const roomId = props.room.room_id;
  const [items, setItems] = createStore<TimelineItem[]>([]);
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  const [reachedStart, setReachedStart] = createSignal(false);
  const [error, setError] = createSignal("");
  const [replyTo, setReplyTo] = createSignal<EventItem | null>(null);
  const [editing, setEditing] = createSignal<EventItem | null>(null);
  const [deleting, setDeleting] = createSignal<EventItem | null>(null);
  const [viewing, setViewing] = createSignal<Media | null>(null);
  const [dragging, setDragging] = createSignal(false);
  let scroller!: HTMLDivElement;
  let readTimer: number | undefined;

  // The scroller uses `flex-direction: column-reverse`, so scrollTop is 0 at
  // the bottom and goes negative upwards. This keeps the view pinned to the
  // newest message, and stable when older messages are added above.
  function distanceFromTop() {
    return scroller.scrollHeight - scroller.clientHeight + scroller.scrollTop;
  }

  async function maybeLoadOlder() {
    if (loadingOlder() || reachedStart()) return;
    if (distanceFromTop() > LOAD_OLDER_THRESHOLD) return;
    setLoadingOlder(true);
    try {
      setReachedStart(await paginateBack(roomId));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingOlder(false);
    }
    // Still not enough to fill the screen? Keep going.
    requestAnimationFrame(maybeLoadOlder);
  }

  function scheduleMarkRead() {
    if (!document.hasFocus()) return;
    clearTimeout(readTimer);
    readTimer = window.setTimeout(() => markRead(roomId).catch(() => {}), 1000);
  }

  function report(task: Promise<unknown>) {
    task.catch((e) => setError(String(e)));
  }

  const actions: MessageActions = {
    onReply: (ev) => {
      setEditing(null);
      setReplyTo(ev);
    },
    onEdit: (ev) => {
      setReplyTo(null);
      setEditing(ev);
    },
    onDelete: (ev) => setDeleting(ev),
    onReact: (ev, key) => ev.item_ref && report(toggleReaction(roomId, ev.item_ref, key)),
    onOpenImage: (media) => setViewing(media),
  };

  function editLastOwnMessage() {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.type === "event" && item.is_own && item.can_edit) {
        actions.onEdit(item);
        return;
      }
    }
  }

  onMount(async () => {
    const unlistenTimeline = await listen<TimelineUpdate>("timeline", (e) => {
      if (e.payload.room_id !== roomId) return;
      applyDiffs(setItems, e.payload.diffs);
      if (items.some((i) => i.type === "timelineStart")) setReachedStart(true);
      scheduleMarkRead();
      requestAnimationFrame(maybeLoadOlder);
    });
    // Files dragged from Explorer arrive as paths through Tauri, not the DOM.
    const unlistenDrop = await getCurrentWebview().onDragDropEvent((e) => {
      const { type } = e.payload;
      if (type === "enter" || type === "over") setDragging(true);
      else if (type === "leave") setDragging(false);
      else if (type === "drop") {
        setDragging(false);
        const paths = e.payload.paths;
        if (paths.length > 0) report(sendFiles(roomId, paths, replyTo()?.event_id ?? null));
      }
    });
    onCleanup(() => {
      unlistenTimeline();
      unlistenDrop();
      clearTimeout(readTimer);
    });

    try {
      await openRoom(roomId);
    } catch (e) {
      setError(String(e));
    }
  });

  /** Show the sender's name only at the start of a run of messages. */
  function startsGroup(index: number): boolean {
    const current = items[index];
    const previous = items[index - 1];
    if (current.type !== "event") return false;
    return !previous || previous.type !== "event" || previous.sender !== current.sender;
  }

  return (
    <section class="timeline" classList={{ dragging: dragging() }}>
      <header class="timeline-header">
        <h2>{props.room.name}</h2>
        <div class="header-actions">
          <Show when={!props.room.is_dm}>
            <button onClick={props.onInvite}>Invite</button>
          </Show>
          <button onClick={props.onLeave}>Leave</button>
        </div>
      </header>

      <div class="timeline-scroll" ref={scroller} onScroll={maybeLoadOlder}>
        <div class="timeline-items">
          <Show when={loadingOlder()}>
            <p class="muted center">Loading older messages…</p>
          </Show>
          <For each={items}>
            {(item, index) => (
              <Switch>
                <Match when={item.type === "event" && item}>
                  {(ev) => (
                    <Message event={ev()} showSender={startsGroup(index())} actions={actions} />
                  )}
                </Match>
                <Match when={item.type === "dateDivider" && item}>
                  {(d) => <div class="date-divider">{formatDay(d().timestamp)}</div>}
                </Match>
                <Match when={item.type === "timelineStart"}>
                  <p class="muted center">This is the beginning of the conversation.</p>
                </Match>
              </Switch>
            )}
          </For>
        </div>
      </div>

      <Show when={error()}>
        <p class="error pad" onClick={() => setError("")} title="Click to dismiss">
          {error()}
        </p>
      </Show>

      <Composer
        roomId={roomId}
        replyTo={replyTo()}
        editing={editing()}
        onCancel={() => {
          setReplyTo(null);
          setEditing(null);
        }}
        onEditLast={editLastOwnMessage}
        onError={setError}
      />

      <Show when={dragging()}>
        <div class="drop-overlay">Drop to send to {props.room.name}</div>
      </Show>
      <Show when={deleting()}>
        {(ev) => <DeleteDialog roomId={roomId} event={ev()} onClose={() => setDeleting(null)} />}
      </Show>
      <Show when={viewing()}>
        {(media) => <ImageViewer media={media()} onClose={() => setViewing(null)} />}
      </Show>
    </section>
  );
}

function DeleteDialog(props: { roomId: string; event: EventItem; onClose: () => void }) {
  const { busy, error, run } = useAction();

  async function remove() {
    await run(() => deleteMessage(props.roomId, props.event.item_ref!));
    if (!error()) props.onClose();
  }

  return (
    <Modal title="Delete message?" onClose={props.onClose}>
      <p class="muted">It will be removed for everyone in the room.</p>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={props.onClose} disabled={busy()}>
          Cancel
        </button>
        <button class="danger" onClick={remove} disabled={busy()}>
          {busy() ? "Deleting…" : "Delete"}
        </button>
      </div>
    </Modal>
  );
}

function ImageViewer(props: { media: Media; onClose: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <div
      class="lightbox"
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
      onKeyDown={(e) => e.key === "Escape" && props.onClose()}
      tabIndex={-1}
      ref={(el) => queueMicrotask(() => el.focus())}
    >
      <img src={mediaUrl(props.media.src, { mime: props.media.mime })} alt={props.media.filename} />
      <div class="lightbox-bar">
        <span class="small">{props.media.filename}</span>
        <Show when={error()}>
          <span class="error small">{error()}</span>
        </Show>
        <button
          disabled={busy()}
          onClick={() => run(() => saveMedia(props.media.src, props.media.filename))}
        >
          {busy() ? "Saving…" : "Save"}
        </button>
        <button onClick={props.onClose}>Close</button>
      </div>
    </div>
  );
}
