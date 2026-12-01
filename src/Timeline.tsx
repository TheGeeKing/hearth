import { createEffect, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { createStore } from "solid-js/store";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  deleteMessage,
  markRead,
  mediaUrl,
  memberNames,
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
import { FloatingEmojiPicker } from "./Pickers";
import { rememberEmoji } from "./lib/emoji";
import { hasKnownName, openProfile, rememberNames, roomName } from "./lib/people";
import { Modal, useAction } from "./ui";
import { AtIcon, HashIcon, LogOutIcon, UserPlusIcon } from "./icons";

type TimelineUpdate = { room_id: string; diffs: ListDiff<TimelineItem>[] };

/** How close to the top (px) before older messages are loaded. */
const LOAD_OLDER_THRESHOLD = 300;
/** Messages from the same sender further apart than this start a new group. */
const GROUP_GAP_MS = 7 * 60 * 1000;
/**
 * Past this many loaded items, staying at the newest messages for TRIM_DELAY_MS
 * reloads the room from the latest messages, which frees the history loaded by
 * scrolling back (here and in the Rust timeline).
 */
const MAX_LOADED_ITEMS = 300;
const TRIM_DELAY_MS = 5000;
/** How close to the bottom (px) counts as "at the newest messages". */
const AT_BOTTOM_THRESHOLD = 50;

export default function Timeline(props: {
  room: RoomSummary;
  onInvite: () => void;
  onLeave: () => void;
  onOpenSettings: () => void;
  onOpenStore: () => void;
}) {
  const roomId = props.room.room_id;
  const name = () => roomName(props.room);
  const [items, setItems] = createStore<TimelineItem[]>([]);
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  const [reachedStart, setReachedStart] = createSignal(false);
  const [error, setError] = createSignal("");
  const [replyTo, setReplyTo] = createSignal<EventItem | null>(null);
  const [editing, setEditing] = createSignal<EventItem | null>(null);
  const [deleting, setDeleting] = createSignal<EventItem | null>(null);
  const [viewing, setViewing] = createSignal<Media | null>(null);
  const [dragging, setDragging] = createSignal(false);
  const [reactPicker, setReactPicker] = createSignal<{ ev: EventItem; anchor: DOMRect } | null>(null);
  let scroller!: HTMLDivElement;
  let readTimer: number | undefined;

  // The scroller uses `flex-direction: column-reverse`, so scrollTop is 0 at
  // the bottom and goes negative upwards. This keeps the view pinned to the
  // newest message, and stable when older messages are added above.
  function distanceFromTop() {
    return scroller.scrollHeight - scroller.clientHeight + scroller.scrollTop;
  }

  function atBottom() {
    return -scroller.scrollTop <= AT_BOTTOM_THRESHOLD;
  }

  let trimTimer: number | undefined;
  /** The room is being reopened: the Rust timeline is briefly gone. */
  let trimming = false;

  /** Not reset by later calls, so busy rooms still get trimmed. */
  function scheduleTrim() {
    if (trimTimer !== undefined || items.length <= MAX_LOADED_ITEMS || !atBottom()) return;
    trimTimer = window.setTimeout(() => {
      trimTimer = undefined;
      trim();
    }, TRIM_DELAY_MS);
  }

  async function trim() {
    if (trimming || loadingOlder() || !atBottom() || items.length <= MAX_LOADED_ITEMS) return;
    trimming = true;
    setReachedStart(false);
    try {
      await openRoom(roomId);
    } catch (e) {
      setError(String(e));
    } finally {
      trimming = false;
    }
  }

  function onScroll() {
    maybeLoadOlder();
    scheduleTrim();
  }

  async function maybeLoadOlder() {
    if (trimming || loadingOlder() || reachedStart()) return;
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
    onReact: (ev, key) => {
      if (!ev.item_ref) return;
      // Adding a reaction counts towards the picker's "Frequently used".
      if (!ev.reactions.some((r) => r.key === key && r.mine)) rememberEmoji(key);
      report(toggleReaction(roomId, ev.item_ref, key));
    },
    onOpenImage: (media) => setViewing(media),
    onPickReaction: (ev, anchor) => setReactPicker({ ev, anchor }),
    onOpenProfile: (userId, anchor) => openProfile(userId, anchor, roomId),
  };

  // Reaction tooltips need the reactors' display names: fetch the ones we
  // don't know yet (each user once per timeline).
  const requestedNames = new Set<string>();
  createEffect(() => {
    const missing = new Set<string>();
    for (const item of items) {
      if (item.type !== "event") continue;
      for (const r of item.reactions)
        for (const id of r.senders)
          if (!requestedNames.has(id) && !hasKnownName(id)) missing.add(id);
    }
    if (missing.size === 0) return;
    missing.forEach((id) => requestedNames.add(id));
    memberNames(roomId, [...missing]).then(rememberNames, () => {});
  });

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
      scheduleTrim();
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
      clearTimeout(trimTimer);
    });

    try {
      await openRoom(roomId);
    } catch (e) {
      setError(String(e));
    }
  });

  /**
   * Show the avatar and name only at the start of a run of messages: a new
   * sender, a reply, or a pause of more than GROUP_GAP_MS.
   */
  function startsGroup(index: number): boolean {
    const current = items[index];
    const previous = items[index - 1];
    if (current.type !== "event") return false;
    if (!previous || previous.type !== "event" || previous.content.kind === "state") return true;
    return (
      previous.sender !== current.sender ||
      !!current.in_reply_to ||
      current.timestamp - previous.timestamp > GROUP_GAP_MS
    );
  }

  return (
    <section class="timeline" classList={{ dragging: dragging() }}>
      <header class="timeline-header">
        <span class="header-icon">
          <Show when={props.room.is_dm} fallback={<HashIcon size={22} />}>
            <AtIcon size={22} />
          </Show>
        </span>
        <Show when={props.room.dm_user} fallback={<h2>{name()}</h2>}>
          {(userId) => (
            <h2>
              <button class="user-link" title={userId()} onClick={(e) => openProfile(userId(), e.currentTarget, roomId)}>
                {name()}
              </button>
            </h2>
          )}
        </Show>
        <div class="header-actions">
          <Show when={!props.room.is_dm}>
            <button class="icon-button" title="Invite people" onClick={props.onInvite}>
              <UserPlusIcon />
            </button>
          </Show>
          <button
            class="icon-button"
            title={props.room.is_dm ? "Leave conversation" : "Leave room"}
            onClick={props.onLeave}
          >
            <LogOutIcon />
          </button>
        </div>
      </header>

      <div class="timeline-scroll" ref={scroller} onScroll={onScroll}>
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
                  <div class="timeline-start">
                    <span class="timeline-start-icon">
                      <Show when={props.room.is_dm} fallback={<HashIcon size={40} />}>
                        <AtIcon size={40} />
                      </Show>
                    </span>
                    <h3>
                      {props.room.is_dm ? name() : `Welcome to #${name()}!`}
                    </h3>
                    <p class="muted">
                      This is the beginning of
                      {props.room.is_dm ? ` your conversation with ${name()}.` : ` the #${name()} room.`}
                    </p>
                  </div>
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
        placeholder={`Message ${props.room.is_dm ? "@" : "#"}${name()}`}
        replyTo={replyTo()}
        editing={editing()}
        onCancel={() => {
          setReplyTo(null);
          setEditing(null);
        }}
        onEditLast={editLastOwnMessage}
        onError={setError}
        onOpenSettings={props.onOpenSettings}
        onOpenStore={props.onOpenStore}
      />

      <Show when={dragging()}>
        <div class="drop-overlay">Drop to send to {name()}</div>
      </Show>
      <Show when={deleting()}>
        {(ev) => <DeleteDialog roomId={roomId} event={ev()} onClose={() => setDeleting(null)} />}
      </Show>
      <Show when={reactPicker()}>
        {(r) => (
          <FloatingEmojiPicker
            anchor={r().anchor}
            onPick={(emoji) => {
              // The picker already counted this emoji: toggle directly.
              const ev = r().ev;
              setReactPicker(null);
              if (ev.item_ref) report(toggleReaction(roomId, ev.item_ref, emoji));
            }}
            onClose={() => setReactPicker(null)}
          />
        )}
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
