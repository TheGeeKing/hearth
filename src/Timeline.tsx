import { createEffect, createMemo, createSignal, flush, For, Match, Show, Switch, untrack } from "solid-js";
import { onSettledAsync } from "./lib/lifecycle";
import { messageNav } from "./lib/messageNav";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  markRead,
  markUnreadFrom as markUnreadFromApi,
  memberNames,
  openRoom,
  paginateBack,
  pinnedEvents,
  roomPermissions,
  setPinned,
  setRoomUnread,
  sendFiles,
  toggleReaction,
  type EventItem,
  type RoomPermissions,
  type RoomSummary,
  type TimelineItem,
  type TypingUpdate,
} from "./lib/api";
import { isUserMuted } from "./lib/mute";
import { userName } from "./lib/people";
import { applyDiffsPlain, type ListDiff } from "./lib/listDiff";
import { captureAnchors, contentShift, drift, type Anchors } from "./lib/scrollAnchor";
import { watchView } from "./lib/steadyView";
import { shiftSpan, type Span } from "./lib/timelineWindow";
import { formatDay, formatTime } from "./lib/format";
import Composer, { ReadOnlyNotice } from "./Composer";
import Message, { firstLinks, flashMessage, type MessageActions } from "./Message";
import { prefetchPreviews } from "./LinkPreview";
import DeleteDialog from "./DeleteDialog";
import Thread from "./Thread";
import FocusedTimeline from "./FocusedTimeline";
import { prefs, setPref } from "./lib/prefs";
import { FloatingEmojiPicker } from "./Pickers";
import { rememberEmoji } from "./lib/emoji";
import { hasKnownName, openProfile, rememberNames, roomName } from "./lib/people";
import { BackCloses } from "./ui";
import ImageViewer, { imagesIn, type Gallery, type Viewing } from "./ImageViewer";
import { ArrowDownIcon } from "./icons";
import MembersPanel from "./MembersPanel";
import RoomHeader from "./RoomHeader";
import RoomStart from "./RoomStart";
import { callProblem, callRoomId, openCall } from "./CallFrame";
import PinnedPanel from "./PinnedPanel";
import SearchPanel from "./SearchPanel";
import { jumpsAsked, takeJump } from "./lib/jump";
import { takeRoomKeys } from "./lib/roomKeys";
import "./styles/messages.css";

type TimelineUpdate = { room_id: string; diffs: ListDiff<TimelineItem>[] };

/**
 * How close the view may get to the top or bottom of the rendered rows before
 * more are rendered: this many screens, and at least EDGE_THRESHOLD px.
 */
const EDGE_SCREENS = 2;
const EDGE_THRESHOLD = 600;
/** Older messages are fetched this many screens ahead while scrolling back. */
const FETCH_SCREENS = 3;
/**
 * They are also fetched this many rows before they are rendered, and the link
 * previews in those rows asked for: a homeserver can take seconds to make one.
 */
const ROWS_AHEAD = 40;
/**
 * Rows in the DOM once scrolling stops, or a few more on a tall screen. Loaded
 * history beyond this is kept as plain data and rendered again when the view
 * scrolls towards it, so the page (DOM nodes, decoded images) stays the same
 * size however far back the user goes.
 */
const MAX_ROWS = 120;
/**
 * Rows rendered per frame while scrolling: as many as this device renders in
 * about CHUNK_MS, which leaves the rest of the frame for drawing them.
 */
const ROW_CHUNK = { min: 2, start: 4, max: 12 };
const CHUNK_MS = 5;
/** The same when the view is about to run out of rows. */
const URGENT_ROW_CHUNK = 30;
/** Rows rendered above a message that is jumped to. */
const ROWS_ABOVE_JUMP = 30;
/** Scrolling is over when nothing has moved for this long. */
const SCROLL_IDLE_MS = 200;
/** Messages from the same sender further apart than this start a new group. */
const GROUP_GAP_MS = 7 * 60 * 1000;
/**
 * Past this many loaded items, staying at the newest messages for TRIM_DELAY_MS
 * reloads the room from the latest messages, which frees the history loaded by
 * scrolling back (here and in the Rust timeline).
 */
const MAX_LOADED_ITEMS = 300;
const TRIM_DELAY_MS = 5000;
/** A trim waits until the user has not scrolled for this long. */
const TRIM_IDLE_MS = 1500;
/** How close to the bottom (px) counts as "at the newest messages". */
const AT_BOTTOM_THRESHOLD = 50;
/** Farther than this from the bottom (px), the "Jump to present" pill shows. */
const AWAY_THRESHOLD = 240;
/** Opening a room with at least this many unread messages lands on the first one. */
const MANY_UNREAD = 20;
/** Give up looking for a message, or the read marker, after this many pages of history. */
const MAX_JUMP_PAGES = 60;
/** The same for a message: one further back opens in a view of its own (`FocusedTimeline`). */
const MAX_MESSAGE_PAGES = 5;
/**
 * Older messages that failed to load are asked for again after this long, then
 * twice as long after each new failure, up to the longest pause.
 */
const RETRY_MS = { first: 2000, longest: 30_000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function Timeline(props: {
  room: RoomSummary;
  onInvite: () => void;
  onRoomSettings: () => void;
  /** Open a room and scroll to a message in it. */
  onOpenMessage: (roomId: string, eventId: string) => void;
  onOpenSettings: () => void;
  onOpenStore: () => void;
  /** Back to the room list: the button only shows on narrow screens. */
  onBack?: () => void;
}) {
  // The Timeline is keyed by room in Chat, so these are fixed for its lifetime.
  const roomId = untrack(() => props.room.room_id);
  const name = () => roomName(props.room);
  /** In the message box a long name would make it two or three lines tall. */
  const shortName = () => {
    const letters = [...name()];
    return letters.length > 28 ? `${letters.slice(0, 27).join("")}…` : name();
  };
  // A plain array in a signal, replaced on every update: a store would wrap
  // every item and field in a reactive proxy, which is a lot of memory for a
  // long history, and rows already re-render whole when their item changes.
  const [items, setItems] = createSignal<TimelineItem[]>([]);
  /** The slice of `items` that is rendered. */
  const [span, setSpan] = createSignal<Span>({ lo: 0, hi: 0 });
  const rows = createMemo(() => items().slice(span().lo, span().hi));
  /** The newest loaded message is rendered (not reading a window of history). */
  const atPresent = () => span().hi >= items().length;
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  const [reachedStart, setReachedStart] = createSignal(false);
  const [error, setError] = createSignal("");
  const [threadId, setThreadIdRaw] = createSignal<string | null>(null);
  const [showPins, setShowPins] = createSignal(false);
  /** Phones: the rest of the header actions, in a sheet. */
  // One side panel at a time.
  const [showSearch, setShowSearch] = createSignal(false);
  const [showMembers, setShowMembers] = createSignal(false);
  const setThreadId = (id: string | null) => {
    setThreadIdRaw(id);
    if (id) {
      setShowPins(false);
      setShowSearch(false);
      setShowMembers(false);
    }
  };
  const [replyTo, setReplyTo] = createSignal<EventItem | null>(null);
  const [editing, setEditing] = createSignal<EventItem | null>(null);
  const [deleting, setDeleting] = createSignal<EventItem | null>(null);
  const [viewing, setViewing] = createSignal<Viewing | null>(null);
  const [permissions, setPermissions] = createSignal<RoomPermissions>({
    can_redact_others: false,
    can_pin: false,
    // Until the room says otherwise: hardly any forbids them.
    can_send: true,
    can_react: true,
    can_invite: false,
  });
  const [pinned, setPinnedIds] = createSignal<string[]>([]);
  const [dragging, setDragging] = createSignal(false);
  const [reactPicker, setReactPicker] = createSignal<{ ev: EventItem; anchor: DOMRect } | null>(null);
  let scroller!: HTMLDivElement;
  let list!: HTMLDivElement;
  let readTimer: number | undefined;
  /** The view is on the very bottom and should stay there as content grows. */
  let stick = true;
  /** A "Jump to present" scroll is under way. */
  let headingToPresent = false;

  // --- Link previews ------------------------------------------------------
  // The homeserver fetches each previewed page, so in an encrypted room a
  // preview would tell it a link the room's messages otherwise hide.
  const previewsOn = () =>
    prefs().linkPreviews && (!props.room.encrypted || prefs().encryptedLinkPreviews);
  /** Previews are off only because the room is encrypted, and a link is on screen. */
  const previewsHeldBack = createMemo(
    () =>
      props.room.encrypted &&
      prefs().linkPreviews &&
      !prefs().encryptedLinkPreviews &&
      !prefs().encryptedPreviewNoticeDismissed &&
      items().some(
        (i) =>
          i.type === "event" &&
          i.content.kind === "text" &&
          firstLinks(i.content.body ?? "").length > 0,
      ),
  );

  // --- Unread state -------------------------------------------------------
  // The summary's count as of opening. The SDK's own marker moves as soon as
  // the room is marked read, so the divider and the bar keep their own copy.
  const initialUnread = untrack(() => props.room.unread_messages || props.room.unread_notifications);
  /** ID of the first unread event: the "New" divider is drawn above it. */
  const [firstUnreadId, setFirstUnreadId] = createSignal<string | null>(null);
  const [barDismissed, setBarDismissed] = createSignal(initialUnread === 0);
  /** What is being looked for in the history, while it loads. */
  const [jumping, setJumping] = createSignal<"unread" | "message" | null>(null);
  /** Changes when a jump starts or is given up: an older one then stops. */
  let jumpTurn = 0;
  const [away, setAway] = createSignal(false);
  /** The newest item the user has had in view; what comes after is "new". */
  const [seenNewestId, setSeenNewestId] = createSignal<string | null>(null);
  let receiptSent = false;
  /** "Mark as unread" was used: no automatic receipt until the user scrolls. */
  let holdRead = false;
  /**
   * The old message being looked at, over the live ones. They are out of sight
   * meanwhile, so nothing is marked as read.
   */
  const [focused, setFocused] = createSignal<{ eventId: string } | null>(null);
  /** It has loaded, and covers the live messages. */
  const [covered, setCovered] = createSignal(false);
  /** Messages can be written: not over old ones, where the answer would not show. */
  const canWrite = () => permissions().can_send && !covered();
  /** The backend has sent what the room starts with. */
  let ready = false;

  function countIncoming(from: number) {
    let n = 0;
    for (let i = from; i < items().length; i++) {
      const item = items()[i];
      if (item.type === "event" && !item.is_own && item.content.kind !== "state") n++;
    }
    return n;
  }
  const firstUnreadIndex = createMemo(() => {
    const id = firstUnreadId();
    return id === null ? -1 : items().findIndex((i) => i.id === id);
  });
  const unreadCount = createMemo(() => {
    const from = firstUnreadIndex();
    return (from < 0 ? 0 : countIncoming(from)) || initialUnread;
  });
  const firstUnreadTime = () => {
    const item = items()[firstUnreadIndex()];
    return item?.type === "event" ? formatTime(item.timestamp) : null;
  };
  const newSinceAway = createMemo(() => {
    const id = seenNewestId();
    const at = id === null ? -1 : items().findIndex((i) => i.id === id);
    return at < 0 ? 0 : countIncoming(at + 1);
  });

  // Follow the SDK's read marker to the first unread event. Once found it stays
  // put, until a receipt we sent makes the marker move to somewhere new.
  createEffect(
    () => {
      const at = items().findIndex((i) => i.type === "readMarker");
      if (at < 0) return null;
      // Untracked: only the items decide, not the write this effect makes.
      const firstUnread = untrack(firstUnreadId);
      // Our own messages are never "new": sending one must not bring the divider
      // and the bar back.
      const next = items()
        .slice(at + 1)
        .find((i) => i.type === "event" && !i.is_own);
      if (!next || next.id === firstUnread) return null;
      return {
        id: next.id,
        noneYet: firstUnread === null,
        current: untrack(firstUnreadIndex),
        target: items().findIndex((i) => i.id === next.id),
      };
    },
    (found) => {
      if (!found) return;
      if (found.noneYet) {
        setFirstUnreadId(found.id);
      } else if (receiptSent) {
        // A receipt we sent moved the marker. Only ever follow it forwards: it
        // can briefly report an older spot (sending a message, reopening the
        // room), and the "first unread" target must not jump back hours.
        if (found.current < 0 || found.target > found.current) {
          setFirstUnreadId(found.id);
          setBarDismissed(false);
        }
        receiptSent = false;
      }
    },
  );

  // The scroller uses `flex-direction: column-reverse`, so scrollTop is 0 at
  // the bottom and goes negative upwards. This keeps the view pinned to the
  // newest message, and stable when older messages are added above.
  function distanceFromTop() {
    return scroller.scrollHeight - scroller.clientHeight + scroller.scrollTop;
  }

  /** The newest message is on screen. */
  function atBottom() {
    return atPresent() && -scroller.scrollTop <= AT_BOTTOM_THRESHOLD;
  }

  // --- Scroll anchoring ---------------------------------------------------
  // Rows change size or come and go above and below the view (history
  // arriving, rows dropped from the rendered span, images loading). The rows
  // on screen are remembered, and after every change the view is scrolled so
  // that they are back in place (see lib/scrollAnchor.ts).
  let anchors: Anchors = { rows: [], scrollTop: 0 };
  /** A smooth scroll to a message is under way: correcting it would stop it. */
  let gliding = false;

  function captureAnchor() {
    anchors = captureAnchors(scroller);
  }

  function restoreAnchor() {
    if (stick) {
      if (scroller.scrollTop !== 0) scroller.scrollTop = 0;
    } else if (!gliding) {
      const delta = drift(scroller, anchors);
      if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
    }
    captureAnchor();
  }

  /**
   * The view scrolled, or its rows are about to change. Content may have changed
   * size since the last frame too, which the resize observer has yet to see: undo
   * that part of the movement here, or it would be taken for scrolling and stay.
   */
  function followScroll() {
    if (!stick && !gliding) {
      const shift = contentShift(scroller, anchors);
      if (Math.abs(shift) >= 1) scroller.scrollTop += shift;
    }
    captureAnchor();
  }

  /** Change the rendered span without moving what is on screen. */
  function moveSpan(next: Span) {
    followScroll();
    // Dropping the newest rows means the view no longer follows the bottom.
    if (next.hi < items().length) stick = false;
    setSpan(next);
    flush(); // the rows are measured right after
    restoreAnchor();
  }

  /** How close (px) to an edge of the rendered rows more are rendered. */
  const edge = () => Math.max(EDGE_THRESHOLD, EDGE_SCREENS * scroller.clientHeight);

  let rowChunk = ROW_CHUNK.start;

  /** Render a few more rows when the view nears an edge of the rendered ones. */
  function extendSpan(): boolean {
    const { lo, hi } = span();
    const len = items().length;
    const above = distanceFromTop();
    const below = -scroller.scrollTop;
    const chunk = (room: number) => (room < scroller.clientHeight ? URGENT_ROW_CHUNK : rowChunk);
    const started = performance.now();
    if (lo > 0 && above < edge()) moveSpan({ lo: Math.max(0, lo - chunk(above)), hi });
    else if (hi < len && below < edge()) moveSpan({ lo, hi: Math.min(len, hi + chunk(below)) });
    else return false;
    const took = performance.now() - started;
    if (took > CHUNK_MS) rowChunk = Math.max(ROW_CHUNK.min, rowChunk >> 1);
    else if (took < CHUNK_MS / 2) rowChunk = Math.min(ROW_CHUNK.max, rowChunk + 1);
    // Dropping rows below moves the scroll position, which can cut a wheel or
    // touch scroll short: it waits for a pause, unless too many pile up.
    if (span().hi - span().lo > 2 * MAX_ROWS) dropFarRows();
    settleLater();
    return true;
  }

  let extendFrame = 0;
  /** Extend by one step per frame, until the view has enough rows around it. */
  function queueExtend() {
    if (extendFrame) return;
    extendFrame = requestAnimationFrame(() => {
      extendFrame = 0;
      if (gliding) return; // taken up again once it has arrived
      if (extendSpan()) queueExtend();
      prefetchAhead();
      void maybeLoadOlder();
    });
  }

  const prefetched = new WeakSet<TimelineItem>();
  /** Ask for the link previews of the rows that come next when scrolling back. */
  function prefetchAhead() {
    if (stick || !previewsOn()) return;
    const { lo } = span();
    for (const item of items().slice(Math.max(0, lo - ROWS_AHEAD), lo)) {
      if (prefetched.has(item)) continue;
      prefetched.add(item);
      if (item.type === "event" && item.content.kind === "text") {
        prefetchPreviews(item.id, firstLinks(item.content.body ?? ""));
      }
    }
  }

  /**
   * Back to MAX_ROWS, dropping only rows well past the distance at which they
   * would be rendered again.
   */
  function dropFarRows() {
    let { lo, hi } = span();
    let excess = hi - lo - MAX_ROWS;
    if (excess <= 0) return;
    const first = lo;
    const rendered = list.querySelectorAll<HTMLElement>(":scope > [data-key]");
    const view = scroller.getBoundingClientRect();
    const keep = 1.5 * edge();
    for (; excess > 0 && rendered[hi - 1 - first].getBoundingClientRect().top > view.bottom + keep; excess--) hi--;
    for (; excess > 0 && rendered[lo - first].getBoundingClientRect().bottom < view.top - keep; excess--) lo++;
    if (lo !== first || hi !== span().hi) moveSpan({ lo, hi });
  }

  let settleTimer: number | undefined;
  function settleLater() {
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      if (gliding) captureAnchor();
      else followScroll();
      gliding = false;
      dropFarRows();
      queueExtend();
    }, SCROLL_IDLE_MS);
  }

  /** Scroll to a rendered element. */
  function scrollToRow(el: Element, behavior: ScrollBehavior, block: ScrollLogicalPosition) {
    gliding = behavior === "smooth";
    el.scrollIntoView({ behavior, block });
    captureAnchor(); // this place is the one to keep
    settleLater();
  }

  function lastItemId() {
    return items().length > 0 ? items()[items().length - 1].id : null;
  }

  let trimTimer: number | undefined;
  let lastScrollAt = 0;
  /** The room is being reopened: the Rust timeline is briefly gone. */
  let trimming = false;

  /**
   * Reopening the room closes its thread in the backend, and drops the pictures
   * the viewer goes through: not while one of them is open.
   */
  const inUse = () => threadId() !== null || viewing() !== null;
  const canTrim = () => items().length > MAX_LOADED_ITEMS && !inUse() && atBottom();

  /** Not reset by later calls, so busy rooms still get trimmed. */
  function scheduleTrim() {
    if (trimTimer !== undefined || !canTrim()) return;
    trimTimer = window.setTimeout(() => {
      trimTimer = undefined;
      // Reopening swaps the whole list: never do it while the user is
      // scrolling, or the view jumps to wherever the shorter list clamps it.
      if (Date.now() - lastScrollAt < TRIM_IDLE_MS) return scheduleTrim();
      trim();
    }, TRIM_DELAY_MS);
  }

  // An open thread or picture holds the history back: once it is closed, the history may go.
  createEffect(
    inUse,
    (used) => {
      if (!used) untrack(scheduleTrim);
    },
    { defer: true },
  );

  function cancelTrim() {
    clearTimeout(trimTimer);
    trimTimer = undefined;
  }

  async function trim() {
    if (trimming || loadingOlder() || !canTrim()) return;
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

  let steady: ReturnType<typeof watchView> | undefined;

  function onScroll() {
    lastScrollAt = Date.now();
    holdRead = false;
    // Remember whether the view sits on the very bottom, so content that
    // grows afterwards (new messages, media loading) keeps it there.
    stick = atPresent() && (headingToPresent || -scroller.scrollTop <= 2);
    if (headingToPresent && scroller.scrollTop === 0) headingToPresent = false;
    followScroll();
    steady?.scrolled();
    if (!atBottom()) cancelTrim();
    setAway(-scroller.scrollTop > AWAY_THRESHOLD);
    if (atBottom()) {
      setSeenNewestId(lastItemId());
      scheduleMarkRead();
    }
    queueExtend();
    settleLater();
    scheduleTrim();
  }

  function cancelJump() {
    jumpTurn++;
    setJumping(null);
    if (!covered()) setFocused(null);
  }

  function jumpToPresent() {
    cancelJump();
    if (!atPresent()) {
      // The newest rows are not rendered: swap them in at once, there is
      // nothing in between worth scrolling through.
      const len = items().length;
      headingToPresent = false;
      gliding = false;
      stick = true;
      setSpan({ lo: Math.max(0, len - MAX_ROWS), hi: len });
      flush(); // scrolled right after
      scroller.scrollTop = 0;
      captureAnchor();
      return;
    }
    scroller.scrollTo({ top: 0, behavior: "smooth" });
    // Content may still grow below the view while it scrolls (messages
    // arriving, media loading): keep following the bottom until it is reached.
    headingToPresent = true;
    stick = true;
  }

  /** The pause after the next failed load. */
  let retryDelay = RETRY_MS.first;
  /** Set during the pause after a failed load: nothing is fetched just for being near the top. */
  let retryTimer: number | undefined;
  /** The device came back online during a load: if that one fails, the next needs no pause. */
  let backOnline = false;
  /** The failed load the user was told of, to say it once, and take it away once a load works. */
  let shownLoadError = "";
  /** The user has left the room. */
  let left = false;

  function endPause() {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  /** The network is back: no need to wait any longer. */
  function retryNow() {
    retryDelay = RETRY_MS.first;
    backOnline = loadingOlder();
    if (retryTimer === undefined) return;
    endPause();
    queueExtend();
  }

  function showLoadError(reason: string) {
    shownLoadError = reason;
    setError(reason);
  }

  /** Load one page of older messages. A failure is thrown, and starts a pause. */
  async function loadOlderPage() {
    backOnline = false;
    setLoadingOlder(true);
    try {
      setReachedStart(await paginateBack(roomId));
      endPause();
      retryDelay = RETRY_MS.first;
      if (shownLoadError && error() === shownLoadError) setError("");
      shownLoadError = "";
    } catch (e) {
      endPause();
      if (backOnline && !left) {
        queueExtend();
      } else if (!left) {
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          queueExtend();
        }, retryDelay);
        retryDelay = Math.min(2 * retryDelay, RETRY_MS.longest);
      }
      throw e;
    } finally {
      setLoadingOlder(false);
    }
  }

  /**
   * Load older pages until `found`, the start of the room, or too many pages.
   * They are added above the view, which stays put, so nothing moves meanwhile.
   */
  async function loadOlderUntil(found: () => boolean, turn: number, maxPages: number) {
    for (let pages = 0; turn === jumpTurn && !found(); ) {
      if (!ready || loadingOlder() || trimming) {
        await sleep(60);
        continue;
      }
      if (reachedStart() || pages >= maxPages) return;
      pages++;
      await loadOlderPage();
      await sleep(80); // let the timeline update reach us
    }
  }

  /** Look for something in the history, then `show` it. A later jump, or scrolling, takes over. */
  async function jump(what: "unread" | "message", found: () => boolean, show: () => void) {
    cancelJump();
    const turn = jumpTurn;
    const current = () => turn === jumpTurn;
    setJumping(what);
    try {
      await loadOlderUntil(found, turn, what === "unread" ? MAX_JUMP_PAGES : MAX_MESSAGE_PAGES);
      if (current()) show();
    } catch (e) {
      if (current()) showLoadError(String(e));
    } finally {
      if (current()) setJumping(null);
    }
  }

  /** Render the rows around a loaded item if they aren't. Returns how to scroll to it. */
  function reveal(index: number): ScrollBehavior {
    const { lo, hi } = span();
    if (index >= lo && index < hi) return "smooth";
    const nlo = Math.max(0, index - ROWS_ABOVE_JUMP);
    stick = false;
    setSpan({ lo: nlo, hi: Math.min(items().length, nlo + MAX_ROWS) });
    flush(); // the row is looked up right after
    return "instant";
  }

  async function jumpToFirstUnread() {
    if (jumping() === "unread") return;
    await jump(
      "unread",
      () => firstUnreadIndex() >= 0,
      () => {
        const behavior = reveal(Math.max(firstUnreadIndex(), 0));
        const target = scroller.querySelector(
          firstUnreadIndex() >= 0 ? ".unread-divider" : ".timeline-start",
        );
        if (target) scrollToRow(target, behavior, "start");
        else setError("Could not find the first unread message.");
      },
    );
  }

  const indexOfEvent = (eventId: string) =>
    items().findIndex((i) => i.type === "event" && i.event_id === eventId);

  /** Back from old messages to the live ones, which stayed as they were. */
  function leaveFocused() {
    if (!focused()) return;
    setFocused(null);
    setCovered(false);
    flush(); // they are scrolled right after
    scheduleMarkRead();
  }

  /**
   * Go to a message: one that is loaded or not far back in the room itself,
   * any other in a view of its own. Everything that leads to a message comes
   * through here: pins, quotes, links and search.
   */
  async function goToMessage(eventId: string) {
    setError("");
    if (indexOfEvent(eventId) >= 0) {
      cancelJump();
      leaveFocused();
      return showMessage(eventId);
    }
    // Already far back: what is asked for next is there too.
    if (covered()) {
      cancelJump();
      setCovered(false);
      setFocused({ eventId });
      return;
    }
    await jump(
      "message",
      () => indexOfEvent(eventId) >= 0,
      () => {
        if (indexOfEvent(eventId) >= 0) showMessage(eventId);
        else if (reachedStart()) setError("That message could not be found in this room.");
        else setFocused({ eventId });
      },
    );
  }

  /** Scroll to a loaded message and flash it. */
  function showMessage(eventId: string) {
    const index = indexOfEvent(eventId);
    const behavior = reveal(index);
    const el = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(items()[index].id)}"]`);
    if (!el) return;
    scrollToRow(el, behavior, "center");
    // Flash the message itself: the row also contains its top margin.
    flashMessage(el.querySelector<HTMLElement>(".message") ?? el);
  }

  async function markAllRead() {
    try {
      await markRead(roomId);
      receiptSent = true;
      setBarDismissed(true);
    } catch (e) {
      setError(String(e));
    }
  }

  /**
   * Fetch older history once few loaded rows are left to render: well ahead
   * while scrolling back, but not just because a room was opened.
   */
  async function maybeLoadOlder() {
    if (left || retryTimer !== undefined) return;
    if (trimming || loadingOlder() || reachedStart() || span().lo > (stick ? 0 : ROWS_AHEAD)) return;
    const ahead = stick ? EDGE_THRESHOLD : Math.max(EDGE_THRESHOLD, FETCH_SCREENS * scroller.clientHeight);
    if (distanceFromTop() > ahead) return;
    try {
      await loadOlderPage();
    } catch (e) {
      // Said once: it may have been dismissed since.
      if (String(e) !== shownLoadError) showLoadError(String(e));
      return; // Tried again after a pause.
    }
    // Still not enough to fill the screen? Keep going.
    queueExtend();
  }

  /** Only when the newest message is on screen and the window is focused. */
  function scheduleMarkRead() {
    if (holdRead || focused() || !document.hasFocus() || !atBottom()) return;
    clearTimeout(readTimer);
    readTimer = window.setTimeout(() => {
      if (holdRead || focused() || !document.hasFocus() || !atBottom()) return;
      markRead(roomId).then(
        () => {
          receiptSent = true;
          setBarDismissed(true);
        },
        () => {},
      );
    }, 1000);
  }

  function report(task: Promise<unknown>) {
    task.catch((e) => setError(String(e)));
  }

  /** Mark `ev` and everything below it as new, as if it had just arrived. */
  async function markUnreadFrom(ev: EventItem) {
    const list = items();
    const at = list.findIndex((i) => i.id === ev.id);
    // The marker sits on the event above; none is loaded above the very first.
    let before: string | null = null;
    for (let i = at - 1; i >= 0 && !before; i--) {
      const item = list[i];
      if (item.type === "event" && item.event_id) before = item.event_id;
    }
    if (at < 0 || !before) {
      setError("Load earlier messages first: there is nothing above this one to mark from.");
      return;
    }
    try {
      holdRead = true;
      await markUnreadFromApi(roomId, before);
      setFirstUnreadId(ev.id);
      setBarDismissed(false);
    } catch (e) {
      holdRead = false;
      setError(String(e));
    }
  }

  /** The pictures of the room, for the viewer. */
  const gallery: Gallery = {
    images: () => imagesIn(items()),
    older: () => {
      if (reachedStart()) return null;
      return () => {
        const first = imagesIn(items())[0]?.id;
        cancelJump();
        return loadOlderUntil(() => imagesIn(items())[0]?.id !== first, jumpTurn, MAX_MESSAGE_PAGES);
      };
    },
  };

  const actions: MessageActions = {
    permissions,
    roomId,
    pinned,
    onMarkUnread: (ev) => void markUnreadFrom(ev),
    onTogglePin: (ev, pin) => {
      if (ev.event_id) report(setPinned(roomId, ev.event_id, pin).then(setPinnedIds));
    },
    onReply: (ev) => {
      leaveFocused();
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
    onOpenImage: (media, id, from = gallery) =>
      setViewing({ media, ...from.images().find((i) => i.id === id), gallery: from }),
    onPickReaction: (ev, anchor) => setReactPicker({ ev, anchor }),
    onOpenProfile: (userId, anchor) => openProfile(userId, anchor, roomId),
    onJumpToEvent: (eventId) => void goToMessage(eventId),
    onOpenThread: (ev) => ev.event_id && setThreadId(ev.event_id),
  };

  function togglePins() {
    const open = !showPins();
    setShowPins(open);
    if (open) {
      setThreadIdRaw(null);
      setShowSearch(false);
      setShowMembers(false);
    }
  }

  function toggleMembers() {
    const open = !showMembers();
    setShowMembers(open);
    if (open) {
      setThreadIdRaw(null);
      setShowSearch(false);
      setShowPins(false);
    }
  }

  function toggleSearch() {
    const open = !showSearch();
    setShowSearch(open);
    if (open) {
      setSearchStart({ query: "", everywhere: false });
      setShowPins(false);
      setShowMembers(false);
      setThreadIdRaw(null);
    }
  }

  // Reaction tooltips need the reactors' display names: fetch the ones we
  // don't know yet (each user once per timeline).
  const requestedNames = new Set<string>();
  const scanned = new WeakSet<object>();
  createEffect(
    () => {
      // Known names are read here, where a change of them is followed.
      const fresh: EventItem[] = [];
      const missing = new Set<string>();
      for (const item of items()) {
        if (item.type !== "event" || scanned.has(item)) continue;
        fresh.push(item);
        for (const r of item.reactions)
          for (const id of r.senders)
            if (!requestedNames.has(id) && !hasKnownName(id)) missing.add(id);
      }
      return { fresh, missing };
    },
    ({ fresh, missing }) => {
      fresh.forEach((item) => scanned.add(item));
      if (missing.size === 0) return;
      missing.forEach((id) => requestedNames.add(id));
      memberNames(roomId, [...missing]).then(rememberNames, () => {});
    },
  );

  function editLastOwnMessage() {
    for (let i = items().length - 1; i >= 0; i--) {
      const item = items()[i];
      if (item.type === "event" && item.is_own && item.can_edit) {
        actions.onEdit(item);
        return;
      }
    }
  }

  const [typers, setTypers] = createSignal<TypingUpdate["users"]>([]);
  const typingText = () => {
    const names = typers()
      .filter((u) => !isUserMuted(u.user_id))
      .map((u) => userName(u.user_id, u.name));
    if (names.length === 0) return "";
    if (names.length === 1) return `${names[0]} is typing…`;
    if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
    return "Several people are typing…";
  };

  /** What the search panel starts with: a new one each time something is looked for from outside. */
  const [searchStart, setSearchStart] = createSignal({ query: "", everywhere: false });
  /** Open the search panel (Ctrl+F), with a text in it when one is given (the quick switcher). */
  function findInRoom(text?: string) {
    // Pressed again, with the panel open: it takes the focus on its own, and keeps what was typed.
    if (text) setSearchStart({ query: text, everywhere: true });
    else if (!showSearch()) setSearchStart({ query: "", everywhere: false });
    setShowSearch(true);
    setShowPins(false);
    setShowMembers(false);
    setThreadIdRaw(null);
  }

  /** Escape: the room is read, if nothing else is going on with it. */
  function markReadFromKey(): boolean {
    const room = props.room;
    // Old messages cover the live ones, or are on their way: nothing here has been seen.
    // A reply or an edit under way is what Escape would leave first.
    if (covered() || focused() || replyTo() || editing()) return false;
    if (!(room.marked_unread || room.unread_notifications > 0 || room.unread_mentions > 0)) return false;
    setRoomUnread(roomId, false).then(
      () => {
        receiptSent = true;
        setBarDismissed(true);
      },
      (e) => setError(String(e)),
    );
    return true;
  }

  onSettledAsync(async (cleanup, gone) => {
    cleanup(takeRoomKeys({ find: findInRoom, markRead: markReadFromKey }));
    cleanup(messageNav(list));
    steady = watchView(scroller, () => stick);
    cleanup(steady.stop);
    cleanup(() => jumpTurn++);
    window.addEventListener("online", retryNow);
    cleanup(() => {
      left = true;
      endPause();
      window.removeEventListener("online", retryNow);
    });
    const loadPermissions = () => roomPermissions(roomId).then((p) => void (gone() || setPermissions(p)), () => {});
    void loadPermissions();
    pinnedEvents(roomId).then(setPinnedIds, () => {});
    const unlistenTyping = await listen<TypingUpdate>("typing", (e) => {
      if (e.payload.room_id === roomId) setTypers(e.payload.users);
    });
    const unlistenTimeline = await listen<TimelineUpdate>("timeline", (e) => {
      if (e.payload.room_id !== roomId) return;
      const old = items();
      followScroll();
      const follow = atPresent() && -scroller.scrollTop <= AWAY_THRESHOLD;
      const next = shiftSpan(span(), old.length, e.payload.diffs, MAX_ROWS, follow);
      // The view is at the top, waiting for these: the date divider there is often replaced,
      // and without rows above it there is nothing to scroll by to make up for it.
      if (!stick && distanceFromTop() < scroller.clientHeight) next.lo = Math.max(0, next.lo - URGENT_ROW_CHUNK);
      setSpan(next);
      setItems(applyDiffsPlain(old, e.payload.diffs));
      flush(); // everything below is about the new list
      ready = true;
      restoreAnchor();
      // Someone (un)pinned a message or changed a rank: room state events are rare, so refresh.
      if (JSON.stringify(e.payload.diffs).includes('"kind":"state"')) {
        pinnedEvents(roomId).then(setPinnedIds, () => {});
        void loadPermissions();
      }
      if (items().some((i) => i.type === "timelineStart")) setReachedStart(true);
      if (atBottom()) setSeenNewestId(lastItemId());
      scheduleMarkRead();
      scheduleTrim();
      // Not enough rendered to fill the screen? Render or fetch more.
      queueExtend();
    });
    // Files dragged from Explorer arrive as paths through Tauri, not the DOM.
    const unlistenDrop = await getCurrentWebview().onDragDropEvent((e) => {
      const { type } = e.payload;
      if (type === "enter" || type === "over") setDragging(canWrite());
      else if (type === "leave") setDragging(false);
      else if (type === "drop") {
        setDragging(false);
        const paths = e.payload.paths;
        if (paths.length > 0 && canWrite()) report(sendFiles(roomId, paths, replyTo()?.event_id ?? null));
      }
    });
    // Leaving the window and coming back: draw the "New" line above whatever
    // arrived in between, whatever the SDK's read marker says.
    let awayAnchorId: string | null = null;
    const lastEventId = () => {
      for (let i = items().length - 1; i >= 0; i--) if (items()[i].type === "event") return items()[i].id;
      return null;
    };
    const onBlur = () => {
      if (awayAnchorId === null) awayAnchorId = lastEventId();
    };
    const onFocus = () => {
      if (awayAnchorId !== null) {
        const from = items().findIndex((i) => i.id === awayAnchorId);
        const missed = from < 0 ? undefined : items().slice(from + 1).find(
          (i) => i.type === "event" && !i.is_own && i.content.kind !== "state",
        );
        if (missed) setFirstUnreadId(missed.id);
        awayAnchorId = null;
      }
      scheduleMarkRead();
    };
    if (!document.hasFocus()) onBlur();
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    // Content changing size (an image loading, the composer growing): stay on
    // the bottom, or keep the row being read where it was.
    const resizeObserver = new ResizeObserver(restoreAnchor);
    cleanup(() => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      unlistenTimeline();
      unlistenTyping();
      unlistenDrop();
      clearTimeout(readTimer);
      clearTimeout(trimTimer);
      clearTimeout(settleTimer);
      cancelAnimationFrame(extendFrame);
      resizeObserver.disconnect();
    });
    // Left already: opening the room now would take the backend away from the next one.
    if (gone()) return;
    resizeObserver.observe(list);
    resizeObserver.observe(scroller);

    try {
      await openRoom(roomId);
    } catch (e) {
      if (!gone()) cancelJump(); // nothing will load
      setError(String(e));
    }
    // Lots of unread messages: start at the first one instead of the bottom.
    if (!gone() && !jumping() && initialUnread >= MANY_UNREAD) jumpToFirstUnread();
  });

  // A link, or a search result in another room, leads to a message of this one.
  createEffect(
    jumpsAsked,
    () => {
      const target = takeJump(roomId);
      // Once this update is done: jumping makes one of its own.
      if (target) queueMicrotask(() => void goToMessage(target));
    },
  );

  /**
   * Show the avatar and name only at the start of a run of messages: a new
   * sender, a reply, or a pause of more than GROUP_GAP_MS.
   */
  function startsGroup(index: number): boolean {
    const current = items()[index];
    const previous = items()[index - 1];
    if (current.type !== "event") return false;
    if (!previous || previous.type !== "event" || previous.content.kind === "state") return true;
    return (
      previous.sender !== current.sender ||
      !!current.in_reply_to ||
      current.timestamp - previous.timestamp > GROUP_GAP_MS
    );
  }

  return (
    <div class="timeline-split">
    <section class={["timeline", { dragging: dragging() }]}>
      <RoomHeader
        room={props.room}
        searchOpen={showSearch()}
        pinsOpen={showPins()}
        membersOpen={showMembers()}
        onToggleSearch={toggleSearch}
        onTogglePins={togglePins}
        onToggleMembers={toggleMembers}
        canInvite={permissions().can_invite}
        onInvite={props.onInvite}
        onRoomSettings={props.onRoomSettings}
        onBack={props.onBack}
        onError={setError}
      />

      <Show when={props.room.is_video_room && callRoomId() !== props.room.room_id}>
        <div class="banner" role="status">
          <span>This is a video room. Its call is always open.</span>
          <span class="banner-actions">
            <button
              onClick={async () => {
                await openCall(props.room.room_id, true);
                if (callProblem()) setError(callProblem());
              }}
            >
              Join the call
            </button>
          </span>
        </div>
      </Show>

      <Show when={previewsHeldBack()}>
        <div class="banner" role="status">
          <span>
            Link previews are off in this encrypted room. Your homeserver fetches every preview,
            so turning them on tells it which links people share here, even though it can't read
            the messages. The linked sites still don't see your address.
          </span>
          <span class="banner-actions">
            <button onClick={() => setPref("encryptedLinkPreviews", true)}>Turn on previews</button>
            <button onClick={() => setPref("encryptedPreviewNoticeDismissed", true)}>
              Dismiss
            </button>
          </span>
        </div>
      </Show>

      <div class="timeline-body">
      <Show when={!barDismissed() && initialUnread > 0 && !covered()}>
        <div class="unread-bar" role="status">
          <span class="unread-bar-text">
            {unreadCount()} new message{unreadCount() === 1 ? "" : "s"}
            <Show when={firstUnreadTime()}>{(t) => <> since {t()}</>}</Show>
          </span>
          <button class="unread-bar-action" onClick={jumpToFirstUnread} disabled={jumping() === "unread"}>
            {jumping() === "unread" ? "Loading…" : "Jump to first unread"}
          </button>
          <button class="unread-bar-action" onClick={markAllRead}>
            Mark as read
          </button>
        </div>
      </Show>
      <div
        class="timeline-scroll"
        inert={covered() || undefined}
        ref={scroller}
        onScroll={onScroll}
        onWheel={() => {
          cancelJump();
          headingToPresent = false;
          gliding = false;
        }}
        onTouchMove={() => {
          cancelJump();
          headingToPresent = false;
          gliding = false;
        }}
      >
        <div class="timeline-items" ref={list}>
          {/* Always the same height: the messages must not move when loading starts or ends. */}
          <Show when={!reachedStart()}>
            <p class="timeline-older muted center">{loadingOlder() ? "Loading older messages…" : ""}</p>
          </Show>
          <For each={rows()}>
            {(item, index) => (
              <div class="timeline-row" data-key={item.id}>
              <Switch>
                <Match when={item.type === "event" && item}>
                  {(ev) => (
                    <>
                      <Show when={ev().id === firstUnreadId()}>
                        <div class="unread-divider">
                          <span>New</span>
                        </div>
                      </Show>
                      <Message
                        event={ev()}
                        showSender={startsGroup(span().lo + index())}
                        actions={actions}
                        linkPreviews={previewsOn()}
                      />
                    </>
                  )}
                </Match>
                <Match when={item.type === "dateDivider" && item}>
                  {(d) => <div class="date-divider">{formatDay(d().timestamp)}</div>}
                </Match>
                <Match when={item.type === "timelineStart"}>
                  <RoomStart
                    room={props.room}
                    canInvite={permissions().can_invite}
                    onInvite={props.onInvite}
                    onRoomSettings={props.onRoomSettings}
                  />
                </Match>
              </Switch>
              </div>
            )}
          </For>
        </div>
      </div>
      <Show when={focused()} keyed>
        {({ eventId }) => (
          <FocusedTimeline
            roomId={roomId}
            eventId={eventId}
            actions={actions}
            linkPreviews={previewsOn()}
            onReady={() => setCovered(true)}
            onFailed={(reason) => {
              setFocused(null);
              setError(`Could not load that message: ${reason}`);
            }}
            onClose={() => {
              leaveFocused();
              jumpToPresent();
            }}
          />
        )}
      </Show>
      <Show when={jumping() === "message" || (focused() && !covered())}>
        <div class="jump-loading" role="status">
          Loading the message…
        </div>
      </Show>
      <Show when={!covered() && (away() || !atPresent())}>
        <button class="jump-present" onClick={jumpToPresent}>
          {newSinceAway() > 0
            ? `${newSinceAway()} new message${newSinceAway() === 1 ? "" : "s"}`
            : "Jump to present"}
          <ArrowDownIcon size={16} />
        </button>
      </Show>
      </div>

      <Show when={error()}>
        <p class="error pad" onClick={() => setError("")} title="Click to dismiss">
          {error()}
        </p>
      </Show>

      <div class="typing-indicator" aria-live="polite">
        {typingText()}
      </div>

      <Show when={permissions().can_send} fallback={<ReadOnlyNotice />}>
      {/* Only hidden over old messages: it holds the files waiting to be sent. */}
      <div style={{ display: covered() ? "none" : "contents" }}>
      <Composer
        roomId={roomId}
        placeholder={`Message ${props.room.is_dm ? "@" : "#"}${shortName()}`}
        replyTo={replyTo()}
        editing={editing()}
        onCancel={() => {
          setReplyTo(null);
          setEditing(null);
        }}
        onResume={(to) => {
          setReplyTo(to.replyTo);
          setEditing(to.editing);
        }}
        onEditLast={editLastOwnMessage}
        onError={setError}
        onOpenSettings={props.onOpenSettings}
        onOpenStore={props.onOpenStore}
      />
      </div>
      </Show>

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
        {(open) => (
          <>
            <BackCloses onClose={() => setViewing(null)} />
            <ImageViewer
              viewing={open()}
              onShow={(image) => setViewing((v) => v && { ...v, ...image })}
              onClose={() => setViewing(null)}
            />
          </>
        )}
      </Show>
    </section>
    {/* Keyed: a new look-up from outside starts the panel again with its text. */}
    <Show when={showSearch() ? searchStart() : null} keyed>
      {(start) => (
        <>
          <BackCloses onClose={() => setShowSearch(false)} />
          <SearchPanel
            initial={start}
            roomId={roomId}
            roomName={name()}
            onOpen={(hit) => (hit.room_id === roomId ? void goToMessage(hit.event_id) : props.onOpenMessage(hit.room_id, hit.event_id))}
            onClose={() => setShowSearch(false)}
          />
        </>
      )}
    </Show>
    <Show when={showMembers()}>
      <BackCloses onClose={() => setShowMembers(false)} />
      <MembersPanel
        roomId={roomId}
        onOpenProfile={(userId, anchor) => openProfile(userId, anchor, roomId)}
        onClose={() => setShowMembers(false)}
      />
    </Show>
    <Show when={showPins()}>
      <BackCloses onClose={() => setShowPins(false)} />
      <PinnedPanel
        roomId={roomId}
        pinned={pinned()}
        canUnpin={permissions().can_pin}
        onJump={(id) => void goToMessage(id)}
        onUnpin={(id) => report(setPinned(roomId, id, false).then(setPinnedIds))}
        onClose={() => setShowPins(false)}
      />
    </Show>
    <Show when={threadId()} keyed>
      {(id) => (
        <>
        <BackCloses onClose={() => setThreadId(null)} />
        <Thread
          roomId={roomId}
          threadId={id}
          actions={actions}
          onClose={() => setThreadId(null)}
          onOpenSettings={props.onOpenSettings}
          onOpenStore={props.onOpenStore}
        />
        </>
      )}
    </Show>
    </div>
  );
}
