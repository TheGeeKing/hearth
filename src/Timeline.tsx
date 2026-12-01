import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { createStore } from "solid-js/store";
import { listen } from "@tauri-apps/api/event";
import {
  markRead,
  openRoom,
  paginateBack,
  sendMessage,
  type EventItem,
  type RoomSummary,
  type TimelineItem,
} from "./lib/api";
import { applyDiffs, type ListDiff } from "./lib/listDiff";
import { avatarColor, formatDay, formatTime } from "./lib/format";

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

  onMount(async () => {
    const unlisten = await listen<TimelineUpdate>("timeline", (e) => {
      if (e.payload.room_id !== roomId) return;
      applyDiffs(setItems, e.payload.diffs);
      if (items.some((i) => i.type === "timelineStart")) setReachedStart(true);
      scheduleMarkRead();
      requestAnimationFrame(maybeLoadOlder);
    });
    onCleanup(() => {
      unlisten();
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
    <section class="timeline">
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
                  {(ev) => <Message event={ev()} showSender={startsGroup(index())} />}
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
        <p class="error pad">{error()}</p>
      </Show>

      <Composer roomId={roomId} onError={setError} />
    </section>
  );
}

function Message(props: { event: EventItem; showSender: boolean }) {
  const ev = () => props.event;
  const name = () => ev().sender_name ?? ev().sender;
  const kind = () => ev().content.kind;

  return (
    <Show
      when={kind() !== "state"}
      fallback={<div class="state-event">{ev().content.body}</div>}
    >
      <article class="message" classList={{ "group-start": props.showSender }}>
        <Show when={props.showSender}>
          <div class="message-meta">
            <span class="sender" style={{ color: avatarColor(ev().sender) }} title={ev().sender}>
              {name()}
            </span>
            <time>{formatTime(ev().timestamp)}</time>
          </div>
        </Show>
        <div
          class="message-body"
          classList={{
            muted: ["redacted", "utd", "other"].includes(kind()),
            "is-notice": kind() === "notice",
            pending: ev().send_state === "sending",
            failed: ev().send_state === "failed",
          }}
          title={formatTime(ev().timestamp)}
        >
          <Switch fallback={ev().content.body}>
            <Match when={kind() === "emote"}>
              <em>* {name()} {ev().content.body}</em>
            </Match>
            <Match when={["image", "video", "audio", "file", "sticker"].includes(kind())}>
              <span class="attachment">
                [{kind()}] {ev().content.body}
              </span>
            </Match>
          </Switch>
          <Show when={ev().edited}>
            <span class="muted small"> (edited)</span>
          </Show>
          <Show when={ev().send_state === "failed"}>
            <span class="error small"> — not sent</span>
          </Show>
        </div>
      </article>
    </Show>
  );
}

function Composer(props: { roomId: string; onError: (e: string) => void }) {
  const [text, setText] = createSignal("");
  let input!: HTMLTextAreaElement;

  async function send() {
    const body = text().trim();
    if (!body) return;
    setText("");
    try {
      await sendMessage(props.roomId, body);
    } catch (e) {
      props.onError(String(e));
      setText(body);
    }
    input.focus();
  }

  onMount(() => input.focus());

  return (
    <form
      class="composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        ref={input}
        rows={1}
        value={text()}
        placeholder="Write a message… (Shift+Enter for a new line)"
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      <button type="submit" disabled={!text().trim()}>
        Send
      </button>
    </form>
  );
}
