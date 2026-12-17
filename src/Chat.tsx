import { createEffect, createMemo, createSignal, createStore, For, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { listen } from "@tauri-apps/api/event";
import RoomList, { RoomAvatar, isSpaceView, roomsInSpaces, spaceRoomIds, type View } from "./RoomList";
import { prefs, setPref, type RoomSort } from "./lib/prefs";
import { isMutedNow, loadMutedUsers, loadMutes, mutedRoomIds, resetMutes } from "./lib/mute";
import { clearMentionRequest } from "./lib/mentions";
import { onSettledAsync } from "./lib/lifecycle";
import { isNarrow } from "./lib/platform";
import { swipe } from "./lib/swipe";
import { moveTo, reorderJustEnded, startReorder } from "./lib/reorder";
import { clearPreviewCache } from "./LinkPreview";
import RoomMenu, { roomMenuHandler } from "./RoomMenu";
import ContextMenu, { openContextMenuAt, type MenuItem } from "./ContextMenu";
import ForwardDialog, { closeForward } from "./Forward";
import ViewSourceDialog, { closeSource } from "./ViewSource";
import { resetPresence } from "./lib/presence";
import { closeModeration, configureUserActions, ModerationDialog } from "./UserActions";
import {
  ChatIcon,
  CompassIcon,
  GearIcon,
  SearchIcon,
  CloseIcon,
  HashIcon,
  LogOutIcon,
  PlusIcon,
  SortIcon,
  StickerIcon,
} from "./icons";
import { avatarColor, initials } from "./lib/format";
import SettingsDialog from "./Settings";
import RoomSettingsDialog from "./RoomSettingsDialog";
import { ReplacedBanner } from "./RoomUpgrade";
import CallFrame from "./CallFrame";
import JoinRequests from "./JoinRequests";
import LiveShareBar from "./LiveShareBar";
import { resetLiveShares } from "./lib/liveShare";
import { requestJump } from "./lib/jump";
import ProfileCard from "./ProfileCard";
import { accountUnread, unreadElsewhere } from "./lib/accounts";
import { loadUserNotes, openProfile, profileTarget, resetPeople, roomName } from "./lib/people";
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
  getUserProfile,
  listAccounts,
  mediaUrl,
  setTrayUnread,
} from "./lib/api";
import { applyDiffs, type ListDiff } from "./lib/listDiff";
import {
  ExploreDialog,
  InviteUserDialog,
  InviteView,
  KnockedView,
  LeaveRoomDialog,
  NewRoomDialog,
  StartChatDialog,
  type RoomDialog,
} from "./Rooms";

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
    if (id && isNarrow() && !history.state?.room) history.pushState({ room: true }, "");
    setSelectedIdRaw(id);
  }
  /** Back from a room to the room list (narrow screens). */
  function leaveRoom() {
    setSelectedIdRaw(null);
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
  const [roomDialog, setRoomDialog] = createSignal<RoomDialog>(null);
  const [roomAction, setRoomAction] = createSignal<"invite" | "leave" | "settings" | null>(null);
  const [spaceSettingsId, setSpaceSettingsId] = createSignal<string | null>(null);
  const spaceSettingsRoom = () => rooms.find((r) => r.room_id === spaceSettingsId());
  const [view, setView] = createSignal<View>("home");
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [storeOpen, setStoreOpen] = createSignal(false);

  const selectedRoom = () => rooms.find((r) => r.room_id === selectedId());
  /** Joined spaces that aren't a sub-space of another joined space. */
  const topSpaces = createMemo(() => {
    const spaces = rooms.filter((r) => r.is_space && !r.is_invite);
    const nested = new Set(spaces.flatMap((s) => s.children));
    const top = spaces.filter((s) => !nested.has(s.room_id));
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
  /** Phones: a filter box above the room list. Spaces stay in so their rooms still resolve. */
  const [roomFilter, setRoomFilter] = createSignal("");
  const listRooms = createMemo(() => {
    const q = roomFilter().trim().toLowerCase();
    return q ? rooms.filter((r) => r.is_space || roomName(r).toLowerCase().includes(q)) : rooms;
  });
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
  /** "Sort" popup under the sidebar's sort button: pick how rooms are ordered. */
  function openSortMenu(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const choice = (label: string, value: RoomSort): MenuItem => ({
      label,
      icon: () => <span class={["radio", { checked: prefs().roomSort === value }]} />,
      onClick: () => setPref("roomSort", value),
    });
    openContextMenuAt(rect.left, rect.bottom + 4, [
      { heading: "Sort" },
      choice("Latest activity", "recent"),
      choice("Unread first", "unread"),
      choice("A–Z", "az"),
      choice(isNarrow() ? "Custom (hold and drag)" : "Custom (drag to reorder)", "custom"),
    ]);
  }
  const sidebarTitle = () =>
    view() === "home" ? "Direct Messages" : view() === "rooms" ? "Rooms" : (currentSpace()?.name ?? "Space");

  /** The last room opened from each space, by space ID. */
  const lastRoomInSpace = new Map<string, string>();

  /** A room picked in the list; remembered for the space being viewed. */
  function selectRoom(roomId: string) {
    const v = view();
    if (isSpaceView(v)) lastRoomInSpace.set(v, roomId);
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
    setRoomDialog(null);
    setSelectedId(roomId);
  }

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
      clearPreviewCache();
    }),
  );

  /** Unread in the other accounts, for the badge on the user panel. */
  const elsewhere = unreadElsewhere(() => props.user.account_id);

  /** The account switcher, opened above the user panel. */
  async function openAccountMenu(anchor: HTMLElement) {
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
    const rect = anchor.getBoundingClientRect();
    // Rough height (rows ~34px) so the menu sits above the panel, not over it.
    openContextMenuAt(rect.left, rect.top - (items.length * 34 + 16), items);
  }

  configureUserActions({ ownUserId: () => props.user.user_id, onOpenRoom: openRoom });

  const [ownAvatar, setOwnAvatar] = createSignal<string | null>(null);

  // The system back button (and swipe) leaves the open room on a narrow screen.
  onSettledAsync((cleanup) => {
    const onPop = () => {
      // Back from a screen opened over the room (settings) lands in the room again.
      if (isNarrow() && !history.state?.room) setSelectedIdRaw(null);
    };
    window.addEventListener("popstate", onPop);
    cleanup(() => window.removeEventListener("popstate", onPop));
  });

  onSettledAsync(async (cleanup) => {
    loadMutes();
    loadMutedUsers();
    getUserProfile(props.user.user_id, null)
      .then((p) => setOwnAvatar(p.avatar))
      .catch(() => {});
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
    <div ref={chatEl} class={["chat", { "room-open": !!selectedId() }]}>
      <RoomMenu />
      <ContextMenu />
      <ForwardDialog rooms={rooms} />
      <ViewSourceDialog />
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
                onContextMenu={(e) => roomMenuHandler(room.room_id, roomName(room), room)(e)}
                onClick={() => {
                  setView("home");
                  setSelectedId(room.room_id);
                }}
              >
                <RoomAvatar room={room} class="rail-avatar" />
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
                onContextMenu={(e) =>
                  roomMenuHandler(space.room_id, space.name, undefined, () => setSpaceSettingsId(space.room_id))(e)
                }
                spaceId={space.room_id}
                onPointerDown={(e) =>
                  startSpaceDrag(e, space.room_id, (ev) =>
                    roomMenuHandler(space.room_id, space.name, undefined, () => setSpaceSettingsId(space.room_id))(ev),
                  )
                }
                dragging={spaceDrag() === space.room_id}
                onClick={() => !reorderJustEnded() && openSpace(space.room_id)}
              >
                <RoomAvatar room={space} class="rail-avatar" />
              </RailButton>
            );
          }}
        </For>
        <div class="rail-separator" />
        <RailButton label="Create a room" variant="action" wideOnly onClick={() => setRoomDialog("new-room")}>
          <PlusIcon size={24} />
        </RailButton>
        {/* A phone has Explore in its tab bar, and the packs in Settings. */}
        <RailButton label="Explore public rooms" variant="action" wideOnly onClick={() => setRoomDialog("explore")}>
          <CompassIcon size={24} />
        </RailButton>
        <RailButton label="Sticker & emoji packs" variant="action" wideOnly onClick={() => setStoreOpen(true)}>
          <StickerIcon size={24} />
        </RailButton>
      </nav>

      <aside class="sidebar">
        <header class="sidebar-header">
          <h1>{sidebarTitle()}</h1>
          <button class="icon-button" title="Sort rooms" onClick={openSortMenu}>
            <SortIcon size={18} />
          </button>
          <button
            class="icon-button new-fab"
            title={view() === "home" ? "Start a chat" : "Create a room"}
            onClick={() => setRoomDialog(view() === "home" ? "start-chat" : "new-room")}
          >
            <PlusIcon size={18} />
          </button>
        </header>
        <Show when={error()}>
          <p class="error pad">{error()}</p>
        </Show>
        <label class="list-search">
          <SearchIcon size={18} />
          <input
            type="search"
            placeholder="Find a chat"
            aria-label="Find a chat"
            value={roomFilter()}
            onInput={(e) => setRoomFilter(e.currentTarget.value)}
          />
          <Show when={roomFilter()}>
            <button type="button" class="icon-button" title="Clear" aria-label="Clear" onClick={() => setRoomFilter("")}>
              <CloseIcon size={16} />
            </button>
          </Show>
        </label>
        <RoomList rooms={listRooms()} muted={muted()} view={view()} selected={selectedId()} onSelect={selectRoom} />
        <footer class="user-panel">
          <button
            class="avatar user-link"
            style={{ background: avatarColor(props.user.user_id) }}
            title="Your profile"
            onClick={(e) => openProfile(props.user.user_id, e.currentTarget)}
          >
            <Show when={ownAvatar()} fallback={initials(props.user.user_id.slice(1))}>
              {(src) => <img class="avatar-fill" src={mediaUrl(src(), { thumb: 32 })} alt="" />}
            </Show>
          </button>
          <button
            class="user-panel-text user-link"
            title="Switch account"
            onClick={(e) => void openAccountMenu(e.currentTarget)}
          >
            <strong>{localpart(props.user.user_id)}</strong>
            <span class="muted small">{props.user.user_id}</span>
            <Show when={elsewhere().notifications}>
              <span class={["count-badge panel-badge", { alert: !!elsewhere().mentions }]}>
                {elsewhere().notifications > 99 ? "99+" : elsewhere().notifications}
              </span>
            </Show>
          </button>
          <button class="icon-button" title="Settings" onClick={() => setSettingsOpen(true)}>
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
        <button class="tab" onClick={() => setRoomDialog("explore")}>
          <CompassIcon size={22} />
          <span>Explore</span>
        </button>
        <button class="tab" onClick={() => setSettingsOpen(true)}>
          <GearIcon size={22} />
          <span>Settings</span>
        </button>
        <button class="tab" title="Your account" onClick={(e) => void openAccountMenu(e.currentTarget)}>
          <span class="avatar tab-avatar" style={{ background: avatarColor(props.user.user_id) }}>
            <Show when={ownAvatar()} fallback={initials(props.user.user_id.slice(1))}>
              {(src) => <img class="avatar-fill" src={mediaUrl(src(), { thumb: 32 })} alt="" />}
            </Show>
          </span>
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
          fallback={<div class="empty-main muted">Pick a conversation on the left.</div>}
        >
          {(_id) => (
            <Show
              when={selectedRoom()}
              fallback={<p class="muted center pad">Opening room…</p>}
            >
              {(room) => (
                <Show
                  when={!room().is_invite && !room().is_knocked}
                  fallback={
                    room().is_knocked ? (
                      <KnockedView room={room()} onCancelled={() => setSelectedId(null)} />
                    ) : (
                      <InviteView room={room()} onDeclined={() => setSelectedId(null)} />
                    )
                  }
                >
                  <JoinRequests roomId={room().room_id} />
                  <LiveShareBar roomId={room().room_id} />
                  <ReplacedBanner roomId={room().room_id} onOpen={openRoom} />
                  <Timeline
                    room={room()}
                    onInvite={() => setRoomAction("invite")}
                    onLeave={() => setRoomAction("leave")}
                    onRoomSettings={() => setRoomAction("settings")}
                    onOpenMessage={(roomId, eventId) => {
                      requestJump(roomId, eventId);
                      openRoom(roomId);
                    }}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onOpenStore={() => setStoreOpen(true)}
                    onBack={leaveRoom}
                  />
                </Show>
              )}
            </Show>
          )}
        </Show>
      </main>

      <Show when={roomDialog() === "start-chat"}>
        <StartChatDialog
          ownUserId={props.user.user_id}
          onClose={() => setRoomDialog(null)}
          onOpened={openRoom}
        />
      </Show>
      <Show when={roomDialog() === "explore"}>
        <ExploreDialog onClose={() => setRoomDialog(null)} onOpened={openRoom} />
      </Show>
      <Show when={roomDialog() === "new-room"}>
        <NewRoomDialog onClose={() => setRoomDialog(null)} onOpened={openRoom} />
      </Show>
      <Show when={roomAction() === "invite" && selectedRoom()}>
        {(room) => (
          <InviteUserDialog
            room={room()}
            ownUserId={props.user.user_id}
            onClose={() => setRoomAction(null)}
          />
        )}
      </Show>
      <Show when={roomAction() === "settings" && selectedRoom()}>
        {(room) => (
          <RoomSettingsDialog
            room={room()}
            onClose={() => setRoomAction(null)}
            onUpgraded={(id) => {
              setRoomAction(null);
              openRoom(id);
            }}
          />
        )}
      </Show>
      <Show when={spaceSettingsRoom()}>
        {(room) => (
          <RoomSettingsDialog
            room={room()}
            onClose={() => setSpaceSettingsId(null)}
            onUpgraded={(id) => {
              setSpaceSettingsId(null);
              openRoom(id);
            }}
          />
        )}
      </Show>
      <Show when={roomAction() === "leave" && selectedRoom()}>
        {(room) => (
          <LeaveRoomDialog
            room={room()}
            onClose={() => setRoomAction(null)}
            onLeft={() => {
              setRoomAction(null);
              setSelectedId(null);
            }}
          />
        )}
      </Show>

      <Show when={profileTarget()} keyed>
        {(target) => <ProfileCard target={target} ownUserId={props.user.user_id} onOpenRoom={openRoom} />}
      </Show>
      <Show when={storeOpen()}>
        <PackStore onClose={() => setStoreOpen(false)} />
      </Show>
      <Show when={settingsOpen()}>
        <SettingsDialog
          user={props.user}
          onSignOut={props.onSignOut}
          onOpenStore={() => {
            setSettingsOpen(false);
            setStoreOpen(true);
          }}
          onClose={() => setSettingsOpen(false)}
        />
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
    </div>
  );
}

function localpart(userId: string) {
  return userId.slice(1).split(":")[0];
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
  onClick: () => void;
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
        onClick={() => props.onClick?.()}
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
