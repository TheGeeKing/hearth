import { createEffect, createMemo, createSignal, flush, For, Match, Show, Switch, untrack } from "solid-js";
import { onSettledAsync } from "./lib/lifecycle";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  markRead,
  markUnreadFrom as markUnreadFromApi,
  isAnimatable,
  mediaUrl,
  memberNames,
  openMedia,
  openRoom,
  paginateBack,
  pinnedEvents,
  roomPermissions,
  setPinned,
  saveMedia,
  sendFiles,
  toggleReaction,
  type EventItem,
  type Media,
  type RoomPermissions,
  type RoomSummary,
  type TimelineItem,
  type TypingUpdate,
} from "./lib/api";
import { isUserMuted } from "./lib/mute";
import { userName } from "./lib/people";
import { applyDiffsPlain, type ListDiff } from "./lib/listDiff";
import { shiftSpan, type Span } from "./lib/timelineWindow";
import { formatDay, formatTime } from "./lib/format";
import Composer from "./Composer";
import Message, { firstLinks, type MessageActions } from "./Message";
import DeleteDialog from "./DeleteDialog";
import Thread from "./Thread";
import { prefs, setPref } from "./lib/prefs";
import { FloatingEmojiPicker } from "./Pickers";
import { rememberEmoji } from "./lib/emoji";
import { hasKnownName, openProfile, rememberNames, roomName } from "./lib/people";
import { BackCloses, useAction, useEscape } from "./ui";
import { isAndroid } from "./lib/platform";
import { ArrowDownIcon, ArrowLeftIcon, MoreVerticalIcon, AtIcon, GearIcon, HashIcon, LogOutIcon, PinIcon, SearchIcon, UsersIcon, UserPlusIcon, VideoIcon } from "./icons";
import { callProblem, callRoomId, openCall } from "./CallFrame";
import MembersPanel from "./MembersPanel";
import PinnedPanel from "./PinnedPanel";
import SearchPanel from "./SearchPanel";
import { takeJump } from "./lib/jump";

type TimelineUpdate = { room_id: string; diffs: ListDiff<TimelineItem>[] };

/**
 * How close (px) the view may get to the top or bottom of the rendered rows
 * before more are rendered, or older messages are fetched.
 */
const EDGE_THRESHOLD = 600;
/**
 * Rows in the DOM at most. Loaded history beyond this is kept as plain data
 * and rendered again when the view scrolls towards it, so the page (DOM nodes,
 * decoded images) stays the same size however far back the user goes.
 */
const MAX_ROWS = 120;
/** Rows rendered or dropped at a time while scrolling. */
const ROW_CHUNK = 30;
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
/** Give up looking for the read marker after this many pages of history. */
const MAX_JUMP_PAGES = 60;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function Timeline(props: {
  room: RoomSummary;
  onInvite: () => void;
  onLeave: () => void;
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
  const [moreOpen, setMoreOpen] = createSignal(false);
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
  const [viewing, setViewing] = createSignal<Media | null>(null);
  const [permissions, setPermissions] = createSignal<RoomPermissions>({
    can_redact_others: false,
    can_pin: false,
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
  const [jumping, setJumping] = createSignal(false);
  const [away, setAway] = createSignal(false);
  /** The newest item the user has had in view; what comes after is "new". */
  const [seenNewestId, setSeenNewestId] = createSignal<string | null>(null);
  let receiptSent = false;
  /** "Mark as unread" was used: no automatic receipt until the user scrolls. */
  let holdRead = false;
  let jumpCancelled = false;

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
  // arriving, rows dropped from the rendered span, images loading). The
  // browser's own scroll anchoring is off: it is unreliable with
  // column-reverse. Instead a visible row is remembered with its offset, and
  // after every change the view is scrolled so that row is back in place.
  let anchor: { key: string; top: number } | null = null;

  function captureAnchor() {
    anchor = null;
    const top = scroller.getBoundingClientRect().top;
    for (const el of list.children) {
      const key = (el as HTMLElement).dataset.key;
      if (!key) continue;
      const rect = el.getBoundingClientRect();
      if (rect.bottom > top) {
        anchor = { key, top: rect.top - top };
        return;
      }
    }
  }

  function restoreAnchor() {
    if (stick) {
      if (scroller.scrollTop !== 0) scroller.scrollTop = 0;
      return;
    }
    const el = anchor && list.querySelector(`[data-key="${CSS.escape(anchor.key)}"]`);
    if (el && anchor) {
      const delta = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
    }
    captureAnchor();
  }

  /** Change the rendered span without moving what is on screen. */
  function moveSpan(next: Span) {
    captureAnchor();
    // Dropping the newest rows means the view no longer follows the bottom.
    if (next.hi < items().length) stick = false;
    setSpan(next);
    restoreAnchor();
  }

  /** Render more rows when the view nears an edge of the rendered ones. */
  function extendSpan() {
    const { lo, hi } = span();
    const len = items().length;
    if (lo > 0 && distanceFromTop() < EDGE_THRESHOLD) {
      const nlo = Math.max(0, lo - ROW_CHUNK);
      moveSpan({ lo: nlo, hi: Math.min(hi, nlo + MAX_ROWS) });
    } else if (hi < len && -scroller.scrollTop < EDGE_THRESHOLD) {
      const nhi = Math.min(len, hi + ROW_CHUNK);
      moveSpan({ lo: Math.max(lo, nhi - MAX_ROWS), hi: nhi });
    } else {
      return;
    }
    requestAnimationFrame(extendSpan);
  }

  function lastItemId() {
    return items().length > 0 ? items()[items().length - 1].id : null;
  }

  let trimTimer: number | undefined;
  let lastScrollAt = 0;
  /** The room is being reopened: the Rust timeline is briefly gone. */
  let trimming = false;

  /** Reopening the room closes its thread in the backend: not while one is being read. */
  const canTrim = () => items().length > MAX_LOADED_ITEMS && threadId() === null && atBottom();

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

  // An open thread holds the history back: once it is closed, the history may go.
  createEffect(
    threadId,
    (id) => {
      if (id === null) untrack(scheduleTrim);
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

  function onScroll() {
    lastScrollAt = Date.now();
    holdRead = false;
    // Remember whether the view sits on the very bottom, so content that
    // grows afterwards (new messages, media loading) keeps it there.
    stick = atPresent() && (headingToPresent || -scroller.scrollTop <= 2);
    if (headingToPresent && scroller.scrollTop === 0) headingToPresent = false;
    captureAnchor();
    if (!atBottom()) cancelTrim();
    setAway(-scroller.scrollTop > AWAY_THRESHOLD);
    if (atBottom()) {
      setSeenNewestId(lastItemId());
      scheduleMarkRead();
    }
    extendSpan();
    maybeLoadOlder();
    scheduleTrim();
  }

  function jumpToPresent() {
    jumpCancelled = true;
    if (!atPresent()) {
      // The newest rows are not rendered: swap them in at once, there is
      // nothing in between worth scrolling through.
      const len = items().length;
      headingToPresent = false;
      stick = true;
      setSpan({ lo: Math.max(0, len - MAX_ROWS), hi: len });
      scroller.scrollTop = 0;
      return;
    }
    scroller.scrollTo({ top: 0, behavior: "smooth" });
    // Content may still grow below the view while it scrolls (messages
    // arriving, media loading): keep following the bottom until it is reached.
    headingToPresent = true;
    stick = true;
  }

  /**
   * Scroll to the first unread message, loading older pages until the read
   * marker is there. Pages are added above the view, which stays put, so
   * nothing moves until the single scroll at the end.
   */
  async function jumpToFirstUnread() {
    if (jumping()) return;
    setJumping(true);
    jumpCancelled = false;
    try {
      for (let pages = 0; firstUnreadIndex() < 0 && pages < MAX_JUMP_PAGES; ) {
        if (jumpCancelled || reachedStart()) break;
        if (loadingOlder() || trimming) {
          await sleep(100);
          continue;
        }
        pages++;
        setLoadingOlder(true);
        try {
          setReachedStart(await paginateBack(roomId));
        } finally {
          setLoadingOlder(false);
        }
        await sleep(80); // let the timeline update reach us
      }
      if (jumpCancelled) return;
      const index = firstUnreadIndex() >= 0 ? firstUnreadIndex() : 0;
      const { lo, hi } = span();
      let behavior: ScrollBehavior = "smooth";
      if (index < lo || index >= hi) {
        // Not rendered: render the rows around it and go there directly.
        const nlo = Math.max(0, index - ROW_CHUNK);
        stick = false;
        setSpan({ lo: nlo, hi: Math.min(items().length, nlo + MAX_ROWS) });
        flush(); // the row is looked up right below
        behavior = "instant";
      }
      const target = scroller.querySelector(
        firstUnreadIndex() >= 0 ? ".unread-divider" : ".timeline-start",
      );
      if (target) target.scrollIntoView({ behavior, block: "start" });
      else setError("Could not find the first unread message.");
    } catch (e) {
      setError(String(e));
    } finally {
      setJumping(false);
    }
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

  /** Fetch older history once every loaded row above is rendered. */
  async function maybeLoadOlder() {
    if (trimming || loadingOlder() || reachedStart() || span().lo > 0) return;
    if (distanceFromTop() > EDGE_THRESHOLD) return;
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

  /** Only when the newest message is on screen and the window is focused. */
  function scheduleMarkRead() {
    if (holdRead || !document.hasFocus() || !atBottom()) return;
    clearTimeout(readTimer);
    readTimer = window.setTimeout(() => {
      if (holdRead || !document.hasFocus() || !atBottom()) return;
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

  const actions: MessageActions = {
    permissions,
    roomId,
    pinned,
    onMarkUnread: (ev) => void markUnreadFrom(ev),
    onTogglePin: (ev, pin) => {
      if (ev.event_id) report(setPinned(roomId, ev.event_id, pin).then(setPinnedIds));
    },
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
    onJumpToEvent: (eventId) => jumpToEvent(eventId),
    onOpenThread: (ev) => ev.event_id && setThreadId(ev.event_id),
  };

  function toggleSearch() {
    const open = !showSearch();
    setShowSearch(open);
    if (open) {
      setShowPins(false);
      setShowMembers(false);
      setThreadIdRaw(null);
    }
  }

  /** Go to a message, loading older history until it turns up. */
  async function goToMessage(eventId: string) {
    const loaded = () => items().some((i) => i.type === "event" && i.event_id === eventId);
    for (let pages = 0; !loaded() && !reachedStart() && pages < MAX_JUMP_PAGES; pages++) {
      try {
        setReachedStart(await paginateBack(roomId));
      } catch (e) {
        setError(String(e));
        return;
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    if (loaded()) jumpToEvent(eventId);
    else setError("That message is too far back to jump to.");
  }

  /** Scroll to a loaded message and flash it. Does nothing if it isn't loaded. */
  function jumpToEvent(eventId: string) {
    const index = items().findIndex((i) => i.type === "event" && i.event_id === eventId);
    if (index < 0) return;
    const key = items()[index].id;
    jumpCancelled = true;
    const { lo, hi } = span();
    let behavior: ScrollBehavior = "smooth";
    if (index < lo || index >= hi) {
      // Not rendered: render the rows around it and go there directly.
      const nlo = Math.max(0, index - ROW_CHUNK);
      stick = false;
      setSpan({ lo: nlo, hi: Math.min(items().length, nlo + MAX_ROWS) });
      flush(); // the row is looked up right below
      behavior = "instant";
    }
    const el = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior, block: "center" });
    // Flash the message itself: the row also contains its top margin.
    const msg = el.querySelector<HTMLElement>(".message") ?? el;
    msg.classList.remove("flash");
    void msg.offsetWidth; // restart the animation if it is already running
    msg.classList.add("flash");
    setTimeout(() => msg.classList.remove("flash"), 2000);
  }

  // Reaction tooltips need the reactors' display names: fetch the ones we
  // don't know yet (each user once per timeline).
  const requestedNames = new Set<string>();
  const scanned = new WeakSet<object>();
  createEffect(items, (list) => {
    const missing = new Set<string>();
    for (const item of list) {
      if (item.type !== "event" || scanned.has(item)) continue;
      scanned.add(item);
      for (const r of item.reactions)
        for (const id of r.senders)
          if (!requestedNames.has(id) && !hasKnownName(id)) missing.add(id);
    }
    if (missing.size === 0) return;
    missing.forEach((id) => requestedNames.add(id));
    memberNames(roomId, [...missing]).then(rememberNames, () => {});
  });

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

  const onFind = (e: KeyboardEvent) => {
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setShowSearch(true);
      setShowPins(false);
      setShowMembers(false);
      setThreadIdRaw(null);
    }
  };

  onSettledAsync(async (cleanup, gone) => {
    window.addEventListener("keydown", onFind);
    cleanup(() => window.removeEventListener("keydown", onFind));
    // Arrived from a search result in another room.
    const target = takeJump(roomId);
    if (target) setTimeout(() => goToMessage(target), 600);
    roomPermissions(roomId).then(setPermissions, () => {});
    pinnedEvents(roomId).then(setPinnedIds, () => {});
    const unlistenTyping = await listen<TypingUpdate>("typing", (e) => {
      if (e.payload.room_id === roomId) setTypers(e.payload.users);
    });
    const unlistenTimeline = await listen<TimelineUpdate>("timeline", (e) => {
      if (e.payload.room_id !== roomId) return;
      const old = items();
      captureAnchor();
      setSpan(shiftSpan(span(), old.length, e.payload.diffs, MAX_ROWS));
      setItems(applyDiffsPlain(old, e.payload.diffs));
      flush(); // everything below is about the new list
      restoreAnchor();
      // Someone (un)pinned a message: room state events are rare, so refresh.
      if (JSON.stringify(e.payload.diffs).includes('"kind":"state"'))
        pinnedEvents(roomId).then(setPinnedIds, () => {});
      if (items().some((i) => i.type === "timelineStart")) setReachedStart(true);
      if (atBottom()) setSeenNewestId(lastItemId());
      scheduleMarkRead();
      scheduleTrim();
      // Not enough rendered to fill the screen? Render or fetch more.
      requestAnimationFrame(() => {
        extendSpan();
        maybeLoadOlder();
      });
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
      resizeObserver.disconnect();
    });
    // Left already: opening the room now would take the backend away from the next one.
    if (gone()) return;
    resizeObserver.observe(list);
    resizeObserver.observe(scroller);

    try {
      await openRoom(roomId);
    } catch (e) {
      setError(String(e));
    }
    // Lots of unread messages: start at the first one instead of the bottom.
    if (initialUnread >= MANY_UNREAD) jumpToFirstUnread();
  });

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
      <header class="timeline-header">
        <Show when={props.onBack}>
          <button class="icon-button mobile-back" title="Back to rooms" aria-label="Back to rooms" onClick={() => props.onBack?.()}>
            <ArrowLeftIcon size={22} />
          </button>
        </Show>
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
        <Show when={moreOpen()}>
          <div class="more-backdrop" onClick={() => setMoreOpen(false)} />
          <BackCloses onClose={() => setMoreOpen(false)} />
        </Show>
        <div class={["header-actions", { "more-open": moreOpen() }]} onClick={() => setMoreOpen(false)}>
          <button
            class={["icon-button keep", { active: callRoomId() === roomId }]}
            title={callProblem() || "Start or join a call"}
            onClick={async () => {
              await openCall(roomId);
              if (callProblem()) setError(callProblem());
            }}
          >
            <VideoIcon size={20} />
          </button>
          <button
            class={["icon-button keep", { active: showSearch() }]}
            title={isAndroid ? "Search messages" : "Search messages (Ctrl+F)"}
            onClick={toggleSearch}
          >
            <SearchIcon size={20} />
          </button>
          <button
            class={["icon-button", { active: showPins() }]}
            title="Pinned messages"
            onClick={() => {
              const open = !showPins();
              setShowPins(open);
              if (open) {
                setThreadIdRaw(null);
                setShowSearch(false);
                setShowMembers(false);
              }
            }}
          >
            <PinIcon size={20} />
          </button>
          <button
            class={["icon-button", { active: showMembers() }]}
            title="Member list"
            onClick={() => {
              const open = !showMembers();
              setShowMembers(open);
              if (open) {
                setThreadIdRaw(null);
                setShowSearch(false);
                setShowPins(false);
              }
            }}
          >
            <UsersIcon size={20} />
          </button>
          <Show when={!props.room.is_dm}>
            <button class="icon-button" title="Room settings" onClick={() => props.onRoomSettings()}>
              <GearIcon size={20} />
            </button>
            <button class="icon-button" title="Invite people" onClick={() => props.onInvite()}>
              <UserPlusIcon />
            </button>
          </Show>
          <button
            class="icon-button leave-action"
            title={props.room.is_dm ? "Leave conversation" : "Leave room"}
            onClick={() => props.onLeave()}
          >
            <LogOutIcon />
          </button>
          <button
            class="icon-button keep more-button"
            title="More"
            aria-label="More"
            onClick={(e) => {
              e.stopPropagation();
              setMoreOpen(true);
            }}
          >
            <MoreVerticalIcon size={22} />
          </button>
        </div>
      </header>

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
      <Show when={!barDismissed() && initialUnread > 0}>
        <div class="unread-bar" role="status">
          <span class="unread-bar-text">
            {unreadCount()} new message{unreadCount() === 1 ? "" : "s"}
            <Show when={firstUnreadTime()}>{(t) => <> since {t()}</>}</Show>
          </span>
          <button class="unread-bar-action" onClick={jumpToFirstUnread} disabled={jumping()}>
            {jumping() ? "Loading…" : "Jump to first unread"}
          </button>
          <button class="unread-bar-action" onClick={markAllRead}>
            Mark as read
          </button>
        </div>
      </Show>
      <div
        class="timeline-scroll"
        ref={scroller}
        onScroll={onScroll}
        onWheel={() => {
          jumpCancelled = true;
          headingToPresent = false;
        }}
        onTouchMove={() => {
          jumpCancelled = true;
          headingToPresent = false;
        }}
      >
        <div class="timeline-items" ref={list}>
          <Show when={loadingOlder()}>
            <p class="muted center">Loading older messages…</p>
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
              </div>
            )}
          </For>
        </div>
      </div>
      <Show when={away() || !atPresent()}>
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

      <Composer
        roomId={roomId}
        placeholder={`Message ${props.room.is_dm ? "@" : "#"}${name()}`}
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
        {(media) => (
          <>
            <BackCloses onClose={() => setViewing(null)} />
            <ImageViewer media={media()} onClose={() => setViewing(null)} />
          </>
        )}
      </Show>
    </section>
    <Show when={showSearch()}>
      <BackCloses onClose={() => setShowSearch(false)} />
      <SearchPanel
        roomId={roomId}
        roomName={name()}
        onOpen={(hit) => (hit.room_id === roomId ? goToMessage(hit.event_id) : props.onOpenMessage(hit.room_id, hit.event_id))}
        onClose={() => setShowSearch(false)}
      />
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
        onJump={jumpToEvent}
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

function ImageViewer(props: { media: Media; onClose: () => void }) {
  const { busy, error, run } = useAction();
  useEscape(() => props.onClose());
  // Fitted to the window by default: a 4K picture is shrunk before it is
  // decoded. Clicking shows it at full size; animated pictures always do.
  const [full, setFull] = createSignal(false);
  const animated = () => isAnimatable(props.media.mime);
  const src = () =>
    animated() || full()
      ? mediaUrl(props.media.src, { mime: props.media.mime })
      : mediaUrl(props.media.src, {
          thumb: Math.max(window.innerWidth, window.innerHeight),
          mime: props.media.mime,
        });
  return (
    <div
      class="lightbox"
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
      tabindex={-1}
      ref={(el) => queueMicrotask(() => el.focus())}
    >
      <div
        class="lightbox-stage"
        onClick={(e) => e.target === e.currentTarget && props.onClose()}
      >
        <img class={{ zoomed: full(), zoomable: !animated() }}
          src={src()}
          alt={props.media.filename}
          title={animated() ? undefined : full() ? "Click to fit the window" : "Click for full size"}
          onClick={() => !animated() && setFull(!full())}
        />
      </div>
      <div class="lightbox-bar">
        <span class="small">{props.media.filename}</span>
        <Show when={error()}>
          <span class="error small">{error()}</span>
        </Show>
        <button
          disabled={busy()}
          title="Open with your default app (a browser or photo viewer)"
          onClick={() => run(() => openMedia(props.media.src, props.media.filename))}
        >
          Open externally
        </button>
        <button
          disabled={busy()}
          onClick={() => run(() => saveMedia(props.media.src, props.media.filename))}
        >
          {busy() ? "Working…" : "Save"}
        </button>
        <button onClick={() => props.onClose()}>Close</button>
      </div>
    </div>
  );
}
