// A message from long ago and what was said around it, over the room's live
// messages, which stay as they are underneath. It is for reading: it marks
// nothing as read, and answering goes back to the live messages.
import { createMemo, createSignal, flush, For, Match, Show, Switch } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { closeFocused, openFocused, paginateFocused, type TimelineItem } from "./lib/api";
import { formatDay } from "./lib/format";
import { onSettledAsync } from "./lib/lifecycle";
import { messageNav } from "./lib/messageNav";
import { applyDiffsPlain, type ListDiff } from "./lib/listDiff";
import { captureAnchors, contentShift, drift, type Anchors } from "./lib/scrollAnchor";
import { watchView } from "./lib/steadyView";
import { imagesIn } from "./ImageViewer";
import Message, { flashMessage, type MessageActions } from "./Message";
import { ArrowDownIcon } from "./icons";
import "./styles/messages.css";

type FocusedUpdate = { view: number; diffs: ListDiff<TimelineItem>[] };

/** How close (px) to an end of what is loaded before more is asked for. */
const EDGE_THRESHOLD = 600;
/** Same grouping rule as the live timeline. */
const GROUP_GAP_MS = 7 * 60 * 1000;

/** Numbers the views, so that an update for one that was closed is told apart. */
let views = 0;

export default function FocusedTimeline(props: {
  roomId: string;
  eventId: string;
  actions: MessageActions;
  linkPreviews: boolean;
  /** The message is on screen: until then the live messages stay visible. */
  onReady: () => void;
  onFailed: (reason: unknown) => void;
  /** Back to the live messages. */
  onClose: () => void;
}) {
  const view = ++views;
  const [items, setItems] = createSignal<TimelineItem[]>([]);
  const [ready, setReady] = createSignal(false);
  const [error, setError] = createSignal("");
  let scroller!: HTMLDivElement;
  let list!: HTMLDivElement;

  /** Which ends are being loaded, or reached. */
  const busy = { back: false, forwards: false };
  const [ended, setEnded] = createSignal({ back: false, forwards: false });

  const find = (eventId: string) =>
    scroller.querySelector<HTMLElement>(`.message[data-event-id="${CSS.escape(eventId)}"]`);

  // What is on screen, to put it back in place when content changes size (see Timeline).
  let anchors: Anchors = { rows: [], scrollTop: 0 };
  const capture = () => void (anchors = captureAnchors(scroller));
  function scrollToCorrect(by: number) {
    if (Math.abs(by) >= 1) scroller.scrollTop += by;
    capture();
  }

  /** Undo what content changing size has moved since `capture`, but not what was scrolled. */
  const follow = () => scrollToCorrect(contentShift(scroller, anchors));

  /** Apply an update without moving what is being read, also when it lands above. */
  function update(diffs: ListDiff<TimelineItem>[]) {
    follow();
    setItems((old) => applyDiffsPlain(old, diffs));
    flush();
    scrollToCorrect(drift(scroller, anchors));
  }

  let steady: ReturnType<typeof watchView> | undefined;
  function onScroll() {
    follow();
    steady?.scrolled();
    loadNear();
  }

  async function load(end: "back" | "forwards") {
    if (busy[end] || ended()[end]) return;
    busy[end] = true;
    try {
      const reached = await paginateFocused(view, end === "forwards");
      setEnded((e) => ({ ...e, [end]: reached }));
    } catch (e) {
      setError(String(e));
      return; // Scrolling tries again.
    } finally {
      busy[end] = false;
    }
    // Still not enough to scroll? Keep going.
    requestAnimationFrame(loadNear);
  }

  function loadNear() {
    if (!scroller.isConnected || !ready()) return;
    const { scrollTop, scrollHeight, clientHeight } = scroller;
    if (scrollTop < EDGE_THRESHOLD) void load("back");
    if (scrollHeight - clientHeight - scrollTop < EDGE_THRESHOLD) void load("forwards");
  }

  onSettledAsync(async (cleanup, gone) => {
    cleanup(messageNav(scroller));
    steady = watchView(scroller);
    cleanup(steady.stop);
    const resizeObserver = new ResizeObserver(() => scrollToCorrect(drift(scroller, anchors)));
    resizeObserver.observe(list);
    resizeObserver.observe(scroller);
    cleanup(() => resizeObserver.disconnect());
    cleanup(() => void closeFocused(view).catch(() => {}));
    const unlisten = await listen<FocusedUpdate>("focused-timeline", (e) => {
      if (e.payload.view !== view || gone()) return;
      update(e.payload.diffs);
      if (ready()) return;
      const target = find(props.eventId);
      if (!target) {
        // Given by the server, but not something that is shown as a message.
        props.onFailed("it can't be shown");
        return;
      }
      setReady(true);
      props.onReady();
      flush(); // it takes its place on screen
      target.scrollIntoView({ block: "center" });
      capture();
      flashMessage(target);
      scroller.focus({ preventScroll: true });
      requestAnimationFrame(loadNear);
    });
    cleanup(unlisten);
    if (gone()) return;
    try {
      await openFocused(props.roomId, props.eventId, view);
    } catch (e) {
      if (!gone()) props.onFailed(e);
    }
  });

  const actions = createMemo((): MessageActions => ({
    ...props.actions,
    // Votes and reactions go through the live timeline, which may not have the message.
    readOnly: true,
    onOpenImage: (media, id) => props.actions.onOpenImage(media, id, { images: () => imagesIn(items()) }),
    onMarkUnread: undefined,
    onDelete: undefined,
    onJumpToEvent: (eventId) => {
      const here = find(eventId);
      if (!here) return props.actions.onJumpToEvent(eventId);
      here.scrollIntoView({ behavior: "smooth", block: "center" });
      flashMessage(here);
    },
  }));

  function startsGroup(index: number): boolean {
    const current = items()[index];
    const previous = items()[index - 1];
    if (current?.type !== "event") return false;
    if (!previous || previous.type !== "event" || previous.content.kind === "state") return true;
    return (
      previous.sender !== current.sender ||
      !!current.in_reply_to ||
      current.timestamp - previous.timestamp > GROUP_GAP_MS
    );
  }

  return (
    <div class={["focused-timeline", { ready: ready() }]} role="region" aria-label="Older messages">
      <div class="focused-scroll" ref={scroller} tabindex={-1} onScroll={onScroll}>
        <div ref={list}>
        <For each={items()}>
          {(item, index) => (
            <div class="timeline-row" data-key={item.id}>
              <Switch>
                <Match when={item.type === "event" && item}>
                  {(ev) => (
                    <Message
                      event={ev()}
                      showSender={startsGroup(index())}
                      actions={actions()}
                      linkPreviews={props.linkPreviews}
                    />
                  )}
                </Match>
                <Match when={item.type === "dateDivider" && item}>
                  {(d) => <div class="date-divider">{formatDay(d().timestamp)}</div>}
                </Match>
              </Switch>
            </div>
          )}
        </For>
        </div>
        <Show when={error()}>
          <p class="error small center">Could not load more messages: {error()}</p>
        </Show>
      </div>
      <Show when={ready()}>
        <div class="focused-bar">
          <span>You're looking at older messages.</span>
          <button type="button" class="focused-present" onClick={() => props.onClose()}>
            Jump to present
            <ArrowDownIcon size={16} />
          </button>
        </div>
      </Show>
    </div>
  );
}
