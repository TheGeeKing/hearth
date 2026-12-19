import { createEffect, createMemo, createSignal, createStore, For, onCleanup, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { listen } from "@tauri-apps/api/event";
import { RoomAvatar, UserAvatar } from "./Avatar";
import RoomList, { isSpaceView, listSections, type View } from "./RoomList";
import { roomsInSpaces, spaceRoomIds, topLevelSpaces } from "./lib/spaces";
import { prefs, setPref, type RoomSort } from "./lib/prefs";
import { isMutedNow, loadMutedUsers, loadMutes, mutedRoomIds, resetMutes } from "./lib/mute";
import { clearMentionRequest } from "./lib/mentions";
import { onSettledAsync } from "./lib/lifecycle";
import { whenNoLayers } from "./lib/backClose";
import { isNarrow, NARROW_QUERY } from "./lib/platform";
import { swipe } from "./lib/swipe";
import { moveTo, reorderJustEnded, startReorder } from "./lib/reorder";
import { clearPreviewCache } from "./LinkPreview";
import { configureRoomMenu, openRoomMenu, resetRoomMenu } from "./RoomMenu";
import MenuDialogs, { closeMenuDialog } from "./rooms/MenuDialogs";
import ContextMenu, { closeContextMenu, openContextMenu, openContextMenuAt, type MenuItem } from "./ContextMenu";
import ForwardDialog, { closeForward } from "./Forward";
import ViewSourceDialog, { closeSource } from "./ViewSource";
import { resetPresence } from "./lib/presence";
import { closeModeration, configureUserActions, ModerationDialog } from "./UserActions";
import {
  ChatIcon,
  CompassIcon,
  GearIcon,
  HashIcon,
  LayersIcon,
  LogOutIcon,
  VideoIcon,
  MessageIcon,
  PlusIcon,
  SortIcon,
  StickerIcon,
} from "./icons";
import SettingsDialog from "./Settings";
import RoomDialogs from "./RoomDialogs";
import Toasts from "./Toasts";
import { resetToasts } from "./lib/toast";
import { ReplacedBanner } from "./RoomUpgrade";
import CallFrame from "./CallFrame";
import JoinRequests from "./JoinRequests";
import LiveShareBar from "./LiveShareBar";
import { resetLiveShares } from "./lib/liveShare";
import { requestJump, resetJump } from "./lib/jump";
import { configureNavigation, resetNavigation, type Navigation } from "./lib/navigation";
import { listFilter, resetListFilter } from "./lib/listFilter";
import ListFilter from "./ListFilter";
import ChatExtras from "./ChatExtras";
import type { PageId } from "./settings/pages";
import { closeRoomPreview } from "./lib/roomLinks";
import RoomPreview from "./RoomPreview";
import { closeDialog, openDialog } from "./lib/dialogs";
import ProfileCard from "./ProfileCard";
import { accountUnread, unreadElsewhere } from "./lib/accounts";
import { loadUserNotes, openProfile, profileTarget, resetPeople, roomName, userName } from "./lib/people";
import { loadOwnProfile, ownProfile } from "./lib/ownProfile";
import PackStore from "./PackStore";
import Timeline from "./Timeline";
import {
  EncryptionBanner,
  RecoveryKeyDialog,
  SetupRecoveryDialog,
  VerificationDialog,
  type Dialog,
} from "./Encryption";
import {
  startEncryption,
  startSearchIndex,
  startSync,
  type EncryptionStatus,
  type RoomSummary,
  type AccountInfo,
  type UserInfo,
  type Verification,
  listAccounts,
  setTrayUnread,
} from "./lib/api";
import { applyDiffs, type ListDiff } from "./lib/listDiff";
import { loadLastRooms, saveLastRooms } from "./lib/lastRooms";
import { ExploreDialog } from "./rooms/Explore";
import { InviteView, KnockedView } from "./rooms/InviteView";
import SpaceHome from "./SpaceHome";
import { StartChatDialog } from "./rooms/StartChat";

const SORTS: { label: string; value: RoomSort }[] = [
  { label: "Latest activity", value: "recent" },
  { label: "Unread first", value: "unread" },
  { label: "A–Z", value: "az" },
  { label: "Custom (drag to reorder)", value: "custom" },
];

export default function Chat(props: {
  user: UserInfo;
  onSignOut: () => void;
  onSwitchAccount: (accountId: string) => void;
  onAddAccount: () => void;
}) {
  const [rooms, setRooms] = createStore<RoomSummary[]>([]);
  const [selectedId, setSelectedIdRaw] = createSignal<string | null>(null);
  /** Open a room. On a narrow screen it becomes a history step, so the system back button returns to the list. */
  function setSelectedId(id: string | null) {
    if (id) {
      stepIn();
      setHomeShown(false);
    }
    setSelectedIdRaw(id);
  }
  /** A space's home is on screen with no room open (on a phone it takes the screen like a room). */
  const [homeShown, setHomeShown] = createSignal(false);
  /** On a narrow screen what is open over the list is one history step: back returns to the list. */
  function stepIn() {
    if (isNarrow() && !history.state?.room) history.pushState({ room: true }, "");
  }
  /** Back from a room (or a space home) to the room list (narrow screens). Takes the history step out too. */
  function leaveRoom() {
    setSelectedIdRaw(null);
    setHomeShown(false);
    if (history.state?.room) history.back();
  }
  let chatEl: HTMLDivElement | undefined;
  /** A swipe from the left edge of the conversation: back, or close the open side panel. */
  function backOrClosePanel() {
    const close = chatEl?.querySelector<HTMLElement>('.thread-panel button[title^="Close"]');
    if (close) close.click();
    else leaveRoom();
  }
  /** Follow the finger while swiping back from a conversation. */
  let stopBackSwipe: (() => void) | undefined;
  onCleanup(() => stopBackSwipe?.());
  function watchBackSwipe(el: HTMLElement) {
    stopBackSwipe = swipe(el, {
        direction: "right",
        canStart: () => isNarrow() && !!selectedId(),
        onMove: (d) => {
          if (chatEl?.querySelector(".thread-panel")) return;
          chatEl?.classList.add("dragging");
          chatEl?.style.setProperty("--drag", `${d}px`);
        },
        onEnd: (d, v, cancelled) => {
          chatEl?.classList.remove("dragging");
          chatEl?.style.removeProperty("--drag");
          if (!cancelled && (d > el.clientWidth * 0.3 || v > 0.55)) backOrClosePanel();
        },
      });
  }
  const [error, setError] = createSignal("");
  const [encryption, setEncryption] = createSignal<EncryptionStatus | null>(null);
  const [verification, setVerification] = createSignal<Verification | null>(null);
  const [dialog, setDialog] = createSignal<Dialog>(null);
  const [newDialog, setNewDialog] = createSignal<"start-chat" | "explore" | null>(null);
  const [view, setView] = createSignal<View>("home");
  /** The app settings are open, on this page (`undefined` is the first one). */
  const [settingsOpen, setSettingsOpen] = createSignal<{ page?: PageId } | null>(null);
  const [storeOpen, setStoreOpen] = createSignal(false);

  const selectedRoom = () => rooms.find((r) => r.room_id === selectedId());
  /** The name of every room the list has had, so that one taken from it can still be named. */
  const seenRooms = new Map<string, string>();
  createEffect(
    () => rooms.map((r) => [r.room_id, roomName(r)] as const),
    (named) => {
      for (const [id, name] of named) seenRooms.set(id, name);
    },
  );
  /** Joined spaces that no other joined space lists (one of a loop, if there is no other way in). */
  const topSpaces = createMemo(() => {
    const top = topLevelSpaces(rooms);
    if (prefs().spaceSort === "recent") {
      const latest = (s: RoomSummary) => {
        const ids = spaceRoomIds(rooms, s.room_id);
        return rooms.reduce((t, r) => (ids.has(r.room_id) ? Math.max(t, r.last_activity ?? 0) : t), 0);
      };
      const stamps = new Map(top.map((s) => [s.room_id, latest(s)]));
      return top.sort((a, b) => stamps.get(b.room_id)! - stamps.get(a.room_id)!);
    }
    // The dragged order; spaces not placed yet go last, as the server lists them.
    const order = prefs().spaceOrder;
    const rank = (s: RoomSummary) => {
      const i = order.indexOf(s.room_id);
      return i < 0 ? order.length : i;
    };
    return top.sort((a, b) => rank(a) - rank(b));
  });

  // --- Dragging spaces on the rail: a mouse drags at once, a finger holds first.
  const [spaceDrag, setSpaceDrag] = createSignal<string | null>(null);
  let railEl: HTMLElement | undefined;

  function startSpaceDrag(e: PointerEvent, id: string, menu: (e: MouseEvent) => void) {
    if (prefs().spaceSort !== "manual") return;
    const el = e.currentTarget as HTMLElement;
    startReorder(e, {
      el,
      items: () => [...(railEl?.querySelectorAll<HTMLElement>("[data-space-id]") ?? [])],
      // The rail runs across the top of a phone.
      axis: railEl && getComputedStyle(railEl).flexDirection === "row" ? "x" : "y",
      scroller: railEl,
      onActive: (on) => setSpaceDrag(on ? id : null),
      onDrop: (index) => setPref("spaceOrder", moveTo(topSpaces().map((s) => s.room_id), id, index)),
      onHold: (x, y) => menu(new MouseEvent("contextmenu", { clientX: x, clientY: y, cancelable: true })),
    });
  }
  // The phone's rail scrolls sideways: keep the open view's icon in sight.
  createEffect(view, () => {
    queueMicrotask(() =>
      railEl?.querySelector(".rail-item.active")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }),
    );
  });
  const inSpaces = createMemo(() => roomsInSpaces(rooms));
  /** Direct messages with something new, shown under the DM icon. */
  const unreadDms = createMemo(() =>
    rooms
      .filter(
        (r) =>
          r.is_dm && !r.is_invite && !muted().has(r.room_id) && (r.unread_notifications > 0 || r.marked_unread),
      )
      .sort((a, b) => (b.last_activity ?? 0) - (a.last_activity ?? 0)),
  );
  const muted = createMemo(() => mutedRoomIds(rooms));
  const currentSpace = () => {
    const v = view();
    return isSpaceView(v) ? rooms.find((r) => r.room_id === v) : undefined;
  };
  /** How the rooms of the sidebar are ordered. */
  const sortChoices = (): MenuItem[] =>
    SORTS.map(({ label, value }) => ({
      label: value === "custom" && isNarrow() ? "Custom (hold and drag)" : label,
      checked: prefs().roomSort === value,
      onClick: () => setPref("roomSort", value),
    }));
  /** The same, under the sidebar's sort button. */
  function openSortMenu(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openContextMenuAt(rect.left, rect.bottom + 4, [{ heading: "Sort" }, ...sortChoices()], { keyboard: e.detail === 0 });
  }
  /** Right-click in the sidebar, beside the rooms. */
  const openListMenu = (e: MouseEvent) =>
    openContextMenu(e, [
      { label: "New chat", icon: () => <MessageIcon size={18} />, onClick: () => setNewDialog("start-chat") },
      { label: "New room", icon: () => <PlusIcon size={18} />, onClick: newRoom },
      "separator",
      { label: "Explore public rooms", icon: () => <CompassIcon size={18} />, onClick: () => setNewDialog("explore") },
      "separator",
      { label: "Sort", icon: () => <SortIcon size={18} />, items: sortChoices() },
    ]);
  /** The window for a new room, starting in the space being viewed. */
  const newRoom = () => openDialog({ kind: "new-room", roomId: currentSpace()?.room_id });
  /** The rail's + : a room or a space, in the space being viewed. */
  function openCreateMenu(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openContextMenuAt(
      rect.right + 4,
      rect.top,
      [
        { label: "New room", icon: () => <HashIcon size={18} />, onClick: newRoom },
        {
          label: "New video room",
          icon: () => <VideoIcon size={18} />,
          onClick: () => openDialog({ kind: "new-room", roomId: currentSpace()?.room_id, video: true }),
        },
        {
          label: "New space",
          icon: () => <LayersIcon size={18} />,
          onClick: () => openDialog({ kind: "new-space", roomId: currentSpace()?.room_id }),
        },
      ],
      { keyboard: e.detail === 0 },
    );
  }
  const sidebarTitle = () =>
    view() === "home" ? "Direct Messages" : view() === "rooms" ? "Rooms" : (currentSpace()?.name ?? "Space");

  /** The last room opened from each space, by space ID. */
  const userId = untrack(() => props.user.user_id);
  const lastRoomInSpace = loadLastRooms(userId);
  // Whatever opened it (the list, the switcher, a notification).
  createEffect(
    () => {
      const v = view();
      const id = selectedId();
      // The room list is read here, where it is followed, not in the second function.
      return isSpaceView(v) && id && spaceRoomIds(rooms, v).has(id) ? ([v, id] as const) : undefined;
    },
    (open) => {
      if (!open || lastRoomInSpace.get(open[0]) === open[1]) return;
      lastRoomInSpace.set(...open);
      saveLastRooms(userId, lastRoomInSpace);
    },
  );

  /** The space whose home can be shown: joined, not only asked for. */
  const homeSpace = () => {
    const space = currentSpace();
    return space && !space.is_invite && !space.is_knocked ? space : undefined;
  };

  /** The space whose home is open went away: back to the list. */
  // Reads only the space, so its own writes do not feed back into it.
  createEffect(
    () => homeSpace()?.room_id,
    (space) => {
      if (space || !untrack(homeShown)) return;
      // A window or menu open over the home owns the newest history steps: taking one
      // back would close it instead. Clear the screen now and the room's step once they are closed.
      setSelectedIdRaw(null);
      setHomeShown(false);
      whenNoLayers(() => {
        if (!selectedId() && !homeShown() && history.state?.room) history.back();
      });
    },
  );

  /** A joined space is not a conversation: choosing one shows its home. */
  const isHomeOnly = (roomId: string) => {
    const room = rooms.find((r) => r.room_id === roomId);
    return !!room?.is_space && !room.is_invite && !room.is_knocked;
  };

  /** A room picked in the list; remembered for the space being viewed. */
  function selectRoom(roomId: string) {
    if (isHomeOnly(roomId)) return openSpaceHome(roomId);
    setSelectedId(roomId);
  }

  /** Switch to a space and reopen the room it was last on, if still there. */
  function openSpace(spaceId: string) {
    setView(spaceId as View);
    // On a phone, picking a space shows its rooms rather than jumping into one.
    if (isNarrow()) return leaveRoom();
    const last = lastRoomInSpace.get(spaceId);
    // A space also lists rooms we are not in, such as one we have left.
    const joined = rooms.some((r) => r.room_id === last);
    if (last && joined && spaceRoomIds(rooms, spaceId).has(last)) setSelectedId(last);
  }

  /** Show the home of a space, whichever room it was last on. */
  function openSpaceHome(spaceId: string) {
    setNewDialog(null);
    setView(spaceId as View);
    stepIn();
    setSelectedIdRaw(null);
    setHomeShown(true);
  }

  /** Switch to a top-level view and open its room with the latest activity. */
  function openLatest(target: "home" | "rooms", filter: (r: RoomSummary) => boolean) {
    if (view() === target) return isNarrow() ? leaveRoom() : undefined;
    setView(target);
    if (isNarrow()) return leaveRoom();
    const latest = rooms
      .filter((r) => !r.is_invite && !r.is_space && filter(r))
      .reduce<RoomSummary | undefined>(
        (best, r) => ((r.last_activity ?? 0) > (best?.last_activity ?? -1) ? r : best),
        undefined,
      );
    if (latest) setSelectedId(latest.room_id);
  }

  /** A dialog created/joined/found a room: show it. */
  function openRoom(roomId: string) {
    if (isHomeOnly(roomId)) return openSpaceHome(roomId);
    setNewDialog(null);
    setSelectedId(roomId);
  }

  /** The sidebar as it was when it last listed the open room, top to bottom. */
  let around: string[] = [];
  const filter = createMemo(() => listFilter({ open: selectedId(), muted: muted(), view: view() }) ?? undefined);
  const listed = createMemo(() =>
    listSections(rooms, view(), muted(), filter(), selectedId()).flatMap((s) => s.rooms.map((r) => r.room_id)),
  );
  createEffect(
    () => (listed().includes(selectedId() ?? "") ? listed() : null),
    (ids) => {
      if (ids) around = ids;
    },
  );

  /** We left this room or space: show what was next to it. Left from its menu, it may not be on screen. */
  function onLeft(id: string) {
    if (view() === id) setView(selectedId() && !selectedRoom()?.is_dm ? "rooms" : "home");
    if (selectedId() !== id) return;
    const at = around.indexOf(id);
    const neighbour = [...around.slice(at + 1), ...around.slice(0, Math.max(at, 0)).reverse()].find((other) =>
      rooms.some((r) => r.room_id === other && other !== id && !r.is_invite && !r.is_knocked),
    );
    if (neighbour) selectRoom(neighbour);
    else leaveRoom();
  }

  /** An invitation or a request is gone: nothing to show in its place. */
  const closeRoom = (id: string) => {
    if (selectedId() === id) leaveRoom();
  };

  /** Unread state of a rail entry: a count of mentions, a dot, or nothing. */
  function unreadIn(filter: (r: RoomSummary) => boolean) {
    const matching = rooms.filter((r) => filter(r) && !muted().has(r.room_id));
    const mentions = matching.reduce((n, r) => n + r.unread_mentions, 0);
    if (mentions > 0) return mentions;
    return matching.some((r) => r.is_invite || r.unread_notifications > 0 || r.marked_unread);
  }

  // The tray icon and taskbar icon show what needs attention: a dot for unread
  // rooms and invites, a number for mentions and unread DMs.
  createEffect(
    () => {
      const live = rooms.filter((r) => !r.is_space && !muted().has(r.room_id));
      const count = live.filter(
        (r) => r.is_invite || r.unread_notifications > 0 || r.marked_unread,
      ).length;
      const pings = live.reduce(
        (n, r) =>
          r.is_invite
            ? n
            : n + (r.is_dm ? Math.max(r.unread_notifications, r.unread_mentions) : r.unread_mentions),
        0,
      );
      return [count, pings] as const;
    },
    ([count, pings]) => {
      setTrayUnread(count, pings).catch(() => {});
    },
  );
  onCleanup(() => setTrayUnread(0, 0).catch(() => {}));
  // Module-level state belongs to the account: don't carry it over to the next one.
  // Disposal may not write signals, so the reset runs just after it (before the
  // next account's Chat can mount: that waits on the backend).
  onCleanup(() =>
    queueMicrotask(() => {
      resetPeople();
      resetMutes();
      resetPresence();
      resetLiveShares();
      clearMentionRequest();
      closeForward();
      closeSource();
      closeModeration();
      closeContextMenu();
      closeDialog();
      closeMenuDialog();
      resetRoomMenu();
      resetJump();
      resetNavigation(navigation);
      resetListFilter();
      closeRoomPreview();
      resetToasts();
      clearPreviewCache();
    }),
  );

  /** Unread in the other accounts, for the badge on the user panel. */
  const elsewhere = unreadElsewhere(() => props.user.account_id);

  /** The account switcher, opened above the user panel. */
  async function openAccountMenu(anchor: HTMLElement, keyboard: boolean) {
    let accounts: AccountInfo[] = [];
    try {
      accounts = await listAccounts();
    } catch (e) {
      console.warn("could not list accounts", e);
    }
    const items: MenuItem[] = [
      { heading: "Accounts" },
      ...accounts.map((a): MenuItem => ({
        label: a.active ? `${a.user_id} (current)` : a.user_id,
        icon: () => <UserAvatar userId={a.user_id} size={18} />,
        badge: a.active ? 0 : accountUnread()[a.account_id]?.notifications,
        badgeAlert: !!accountUnread()[a.account_id]?.mentions,
        onClick: () => {
          if (!a.active) props.onSwitchAccount(a.account_id);
        },
      })),
      "separator",
      { label: "Add account", icon: () => <PlusIcon size={16} />, onClick: props.onAddAccount },
      {
        label: "Sign out of this account",
        icon: () => <LogOutIcon size={16} />,
        danger: true,
        onClick: props.onSignOut,
      },
    ];
    // Its bottom edge sits just above the user panel, whatever its height turns out to be.
    const { left, top } = (anchor.closest(".user-panel") ?? anchor).getBoundingClientRect();
    openContextMenuAt(left + 8, top - 4, items, { keyboard, above: true });
  }

  configureUserActions({ ownUserId: () => props.user.user_id, onOpenRoom: openRoom });
  const navigation: Navigation = {
    openRoom,
    openSpace,
    openSettings: (page) => setSettingsOpen({ page }),
    startChat: () => setNewDialog("start-chat"),
    newRoom,
    explore: () => setNewDialog("explore"),
  };
  configureNavigation(navigation);
  configureRoomMenu({ rooms: () => rooms, onOpenRoom: openRoom, onGone: closeRoom, onOpenSpaceHome: openSpaceHome });

  const ownName = () => userName(props.user.user_id, ownProfile(props.user.user_id)?.name);

  // The system back button (and swipe) leaves the open room on a narrow screen.
  onSettledAsync((cleanup) => {
    const onPop = () => {
      // Back from a screen opened over the room (settings) lands in the room again.
      if (isNarrow() && !history.state?.room) {
        setSelectedIdRaw(null);
        setHomeShown(false);
      }
    };
    window.addEventListener("popstate", onPop);
    cleanup(() => window.removeEventListener("popstate", onPop));
    // A room opened on a wide screen has no history step yet: add it when the window narrows.
    const narrow = window.matchMedia(NARROW_QUERY);
    const onNarrow = () => {
      if (narrow.matches && (selectedId() || homeShown())) stepIn();
    };
    narrow.addEventListener("change", onNarrow);
    cleanup(() => narrow.removeEventListener("change", onNarrow));
  });

  onSettledAsync(async (cleanup) => {
    loadMutes();
    loadMutedUsers();
    loadOwnProfile(props.user.user_id).catch(() => {});
    // Listen before starting anything so no early event is missed.
    const unlisteners = await Promise.all([
      listen<ListDiff<RoomSummary>[]>("room-list", (e) => applyDiffs(setRooms, e.payload, "room_id")),
      listen<EncryptionStatus>("encryption-status", (e) => setEncryption(e.payload)),
      listen<Verification>("verification", (e) => setVerification(e.payload)),
    ]);
    cleanup(() => unlisteners.forEach((unlisten) => unlisten()));

    loadUserNotes().catch((e) => console.warn("could not load user notes", e));
    try {
      setEncryption(await startEncryption());
      await startSync();
      startSearchIndex(prefs().searchIndex, prefs().searchHistory).catch((e) =>
        console.warn("could not start the search index", e),
      );
    } catch (e) {
      setError(`Could not start sync: ${e}`);
    }
  });

  return (
    <div ref={chatEl} class={["chat", { "room-open": !!selectedId() || homeShown() }]}>
      <ContextMenu />
      <ForwardDialog rooms={rooms} />
      <ViewSourceDialog />
      <RoomPreview rooms={rooms} onOpenRoom={openRoom} onOpenSpace={openSpace} />
      <ModerationDialog />
      <div class="list-pane">
      <nav ref={railEl} class={["rail", { "rail-reordering": !!spaceDrag() }]} aria-label="Views">
        <RailButton
          label="Direct messages"
          active={view() === "home"}
          unread={unreadIn((r) => r.is_dm || r.is_invite)}
          onClick={() => openLatest("home", (r) => r.is_dm)}
        >
          <ChatIcon size={24} />
        </RailButton>
        <For each={unreadDms()}>
          {(room) => (
            <div class={["rail-item rail-dm", { active: selectedId() === room.room_id }]}>
              <button
                class="rail-button rail-dm-button"
                title={roomName(room)}
                aria-label={`Unread messages from ${roomName(room)}`}
                onContextMenu={(e) => void openRoomMenu(e, room)}
                onClick={() => {
                  setView("home");
                  setSelectedId(room.room_id);
                }}
              >
                <RoomAvatar room={room} size={36} />
              </button>
              <Show when={room.unread_mentions || room.unread_notifications}>
                <span class="rail-badge">{room.unread_mentions || room.unread_notifications}</span>
              </Show>
            </div>
          )}
        </For>
        <RailButton
          label="Rooms"
          active={view() === "rooms"}
          unread={unreadIn((r) => !r.is_dm && !r.is_space && !(prefs().hideSpaceRooms && inSpaces().has(r.room_id)))}
          onClick={() =>
            openLatest("rooms", (r) => !r.is_dm && !(prefs().hideSpaceRooms && inSpaces().has(r.room_id)))
          }
        >
          <HashIcon size={24} />
        </RailButton>
        <Show when={topSpaces().length > 0}>
          <div class="rail-separator" />
        </Show>
        <For each={topSpaces()}>
          {(space) => {
            const unread = createMemo(() => {
              const ids = spaceRoomIds(rooms, space.room_id);
              return unreadIn((r) => ids.has(r.room_id));
            });
            return (
              <RailButton
                label={space.name}
                active={view() === space.room_id}
                unread={unread()}
                muted={isMutedNow(space.room_id)}
                onContextMenu={(e) => void openRoomMenu(e, space)}
                spaceId={space.room_id}
                onPointerDown={(e) => startSpaceDrag(e, space.room_id, (ev) => void openRoomMenu(ev, space))}
                dragging={spaceDrag() === space.room_id}
                onClick={() => !reorderJustEnded() && openSpace(space.room_id)}
              >
                <RoomAvatar room={space} size={48} />
              </RailButton>
            );
          }}
        </For>
        <div class="rail-separator" />
        <RailButton label="Create a room or a space" variant="action" onClick={openCreateMenu}>
          <PlusIcon size={24} />
        </RailButton>
        {/* A phone has Explore in its tab bar, and the packs in Settings. */}
        <RailButton label="Explore public rooms" variant="action" wideOnly onClick={() => setNewDialog("explore")}>
          <CompassIcon size={24} />
        </RailButton>
        <RailButton label="Sticker & emoji packs" variant="action" wideOnly onClick={() => setStoreOpen(true)}>
          <StickerIcon size={24} />
        </RailButton>
      </nav>

      <aside class="sidebar">
        <header class="sidebar-header">
          <Show when={currentSpace()} fallback={<h1>{sidebarTitle()}</h1>}>
            <h1>
              <button class="space-title" title="Space home" aria-label={`${sidebarTitle()} home`} onClick={() => openSpaceHome(view())}>
                {sidebarTitle()}
              </button>
            </h1>
          </Show>
          <button class="icon-button" title="Sort rooms" onClick={openSortMenu}>
            <SortIcon size={18} />
          </button>
          <button
            class="icon-button new-fab"
            title={view() === "home" ? "Start a chat" : "Create a room"}
            onClick={() => (view() === "home" ? setNewDialog("start-chat") : newRoom())}
          >
            <PlusIcon size={18} />
          </button>
        </header>
        <Show when={error()}>
          <p class="error pad">{error()}</p>
        </Show>
        <ListFilter rooms={rooms} view={view()} muted={muted()} filter={filter()} />
        <RoomList
          rooms={rooms}
          filter={filter()}
          muted={muted()}
          view={view()}
          selected={selectedId()}
          onSelect={selectRoom}
          onListMenu={openListMenu}
          onOpenSpace={openSpaceHome}
        />
        <footer class="user-panel">
          <button
            class="avatar-button"
            title="Your profile"
            onClick={(e) => openProfile(props.user.user_id, e.currentTarget)}
          >
            <UserAvatar
              userId={props.user.user_id}
              name={ownName()}
              src={ownProfile(props.user.user_id)?.avatar ?? null}
              size={32}
            />
          </button>
          <button
            class="user-panel-text user-link"
            title="Switch account"
            onClick={(e) => void openAccountMenu(e.currentTarget, e.detail === 0)}
          >
            <strong>{ownName()}</strong>
            <span class="muted small">{props.user.user_id}</span>
            <Show when={elsewhere().notifications}>
              <span class={["count-badge panel-badge", { alert: !!elsewhere().mentions }]}>
                {elsewhere().notifications > 99 ? "99+" : elsewhere().notifications}
              </span>
            </Show>
          </button>
          <button class="icon-button" title="Settings" onClick={() => setSettingsOpen({})}>
            <GearIcon size={18} />
          </button>
        </footer>
      </aside>
      {/* Phones: Discord-style tabs along the bottom instead of the user panel. */}
      <nav class="tabbar" aria-label="Main">
        <button class="tab active" aria-current="page">
          <ChatIcon size={22} />
          <span>Chats</span>
        </button>
        <button class="tab" onClick={() => setNewDialog("explore")}>
          <CompassIcon size={22} />
          <span>Explore</span>
        </button>
        <button class="tab" onClick={() => setSettingsOpen({})}>
          <GearIcon size={22} />
          <span>Settings</span>
        </button>
        <button class="tab" title="Your account" onClick={(e) => void openAccountMenu(e.currentTarget, e.detail === 0)}>
          <UserAvatar
            userId={props.user.user_id}
            name={ownName()}
            src={ownProfile(props.user.user_id)?.avatar ?? null}
            size={28}
          />
          <span>You</span>
          <Show when={elsewhere().notifications}>
            <span class="count-badge tab-badge">{elsewhere().notifications > 99 ? "99+" : elsewhere().notifications}</span>
          </Show>
        </button>
      </nav>
      </div>

      <CallFrame />
      <main class="main" ref={watchBackSwipe}>
        <EncryptionBanner status={encryption()} onOpen={setDialog} />
        {/* Keyed on the room ID only: a new timeline per room, but unread or
            name updates of the same room must not remount it. */}
        <Show
          when={selectedId()}
          keyed
          fallback={
            <Show
              when={homeSpace()?.room_id}
              keyed
              fallback={<div class="empty-main muted">Pick a conversation on the left.</div>}
            >
              {/* By ID: the space changes with each update of the list, its home stays. */}
              {(_spaceId) => (
                <Show when={homeSpace()}>
                  {(space) => (
                    <SpaceHome space={space()} rooms={rooms} onOpenRoom={openRoom} onOpenSpace={openSpaceHome} />
                  )}
                </Show>
              )}
            </Show>
          }
        >
          {(_id) => (
            <Show
              when={selectedRoom()}
              fallback={
                // The list has had this room: it was taken from us. Otherwise it has not arrived yet.
                <Show when={seenRooms.get(_id)} fallback={<p class="muted center pad">Opening room…</p>}>
                  {(name) => (
                    <div class="empty-main left-room">
                      <h2>You are no longer in this room</h2>
                      <p class="muted">{name()}</p>
                      <button onClick={leaveRoom}>Back to the list</button>
                    </div>
                  )}
                </Show>
              }
            >
              {(room) => (
                <Show
                  when={!room().is_invite && !room().is_knocked}
                  fallback={
                    // By the ID the view is keyed on: the answer can come after the list dropped the room.
                    room().is_knocked ? (
                      <KnockedView room={room()} onCancelled={() => closeRoom(_id)} />
                    ) : (
                      <InviteView
                        room={room()}
                        onDeclined={() => closeRoom(_id)}
                        onAccepted={(joined) => joined.is_space && openSpaceHome(joined.room_id)}
                      />
                    )
                  }
                >
                  <JoinRequests roomId={room().room_id} />
                  <LiveShareBar roomId={room().room_id} />
                  <ReplacedBanner roomId={room().room_id} onOpen={openRoom} />
                  <Timeline
                    room={room()}
                    onInvite={() => openDialog({ kind: "invite", roomId: room().room_id })}
                    onRoomSettings={() => openDialog({ kind: "settings", roomId: room().room_id })}
                    onOpenMessage={(roomId, eventId) => {
                      requestJump(roomId, eventId);
                      openRoom(roomId);
                    }}
                    onOpenSettings={() => setSettingsOpen({})}
                    onOpenStore={() => setStoreOpen(true)}
                    onBack={leaveRoom}
                  />
                </Show>
              )}
            </Show>
          )}
        </Show>
      </main>

      <Show when={newDialog() === "start-chat"}>
        <StartChatDialog
          rooms={rooms}
          ownUserId={props.user.user_id}
          onClose={() => setNewDialog(null)}
          onOpened={openRoom}
        />
      </Show>
      <Show when={newDialog() === "explore"}>
        <ExploreDialog onClose={() => setNewDialog(null)} onOpened={openRoom} />
      </Show>
      <Toasts />
      <RoomDialogs
        rooms={rooms}
        ownUserId={props.user.user_id}
        onOpenRoom={openRoom}
        onOpenSpace={openSpaceHome}
        onLeft={onLeft}
      />
      <MenuDialogs onDeclined={closeRoom} />

      <Show when={profileTarget()} keyed>
        {(target) => <ProfileCard target={target} ownUserId={props.user.user_id} onOpenRoom={openRoom} />}
      </Show>
      <Show when={storeOpen()}>
        <PackStore onClose={() => setStoreOpen(false)} />
      </Show>
      {/* Keyed: opening the settings again, on another page, shows that page. */}
      <Show when={settingsOpen()} keyed>
        {(opened) => (
          <SettingsDialog
            user={props.user}
            page={opened.page}
            onSignOut={props.onSignOut}
            onOpenStore={() => {
              setSettingsOpen(null);
              setStoreOpen(true);
            }}
            onClose={() => setSettingsOpen(null)}
          />
        )}
      </Show>
      <Show when={dialog() === "recovery-key"}>
        <RecoveryKeyDialog onClose={() => setDialog(null)} />
      </Show>
      <Show when={dialog() === "setup-recovery"}>
        <SetupRecoveryDialog onClose={() => setDialog(null)} />
      </Show>
      <Show when={verification()}>
        {(v) => <VerificationDialog verification={v()} onClose={() => setVerification(null)} />}
      </Show>
      <ChatExtras rooms={rooms} selected={selectedId()} view={view()} muted={muted()} order={listed} />
    </div>
  );
}

/** A round rail icon with Discord's left-edge pill for selection and unread. */
function RailButton(props: {
  label: string;
  active?: boolean;
  /** A number shows a mention badge; `true` shows the unread pill. */
  unread?: number | boolean;
  variant?: "action";
  /** Left out of a phone's rail: it is somewhere else there. */
  wideOnly?: boolean;
  muted?: boolean;
  onContextMenu?: (e: MouseEvent) => void;
  /** A space: its ID, and the pointer handler that starts dragging it. */
  spaceId?: string;
  onPointerDown?: (e: PointerEvent) => void;
  dragging?: boolean;
  /** Where the dragged space would land, relative to this icon. */
  dropMark?: "before" | "after";
  onClick: (e: MouseEvent) => void;
  children: JSX.Element;
}) {
  return (
    <div
      class={["rail-item", {
        active: props.active,
        "wide-only": props.wideOnly,
        unread: !!props.unread,
        muted: props.muted,
        dragging: props.dragging,
      }]}
      data-space-id={props.spaceId}
      // An <img> would start the browser's own image drag and cancel ours.
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={(e) => props.onPointerDown?.(e)}
    >
      <button
        class={["rail-button", { action: props.variant === "action" }]}
        title={props.label}
        aria-label={props.label}
        aria-pressed={props.active === undefined ? undefined : props.active ? "true" : "false"}
        onClick={(e) => props.onClick?.(e)}
        onContextMenu={(e) => props.onContextMenu?.(e)}
      >
        {props.children}
      </button>
      <Show when={typeof props.unread === "number"}>
        <span class="rail-badge">{props.unread as number}</span>
      </Show>
    </div>
  );
}
