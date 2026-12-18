// What can be done with a room, a conversation or a space of the list, as menu
// entries. Each kind has its own list of groups: an entry that does not apply
// is left out, and a group with none left disappears with its separator.
import { untrack } from "solid-js";
import {
  acceptInvite,
  cancelKnock,
  declineInvite,
  roomLink,
  roomMenuInfo,
  roomPushMode,
  setRoomDirect,
  setRoomPushMode,
  setRoomTag,
  setRoomUnread,
  setSpaceChild,
  type PushMode,
  type RoomMenuInfo,
  type RoomSummary,
} from "./lib/api";
import { describeMute, isMutedNow, MUTE_CHOICES, MUTE_FOREVER, muteEnd, muteRoom, unmuteRoom } from "./lib/mute";
import { openDialog } from "./lib/dialogs";
import { openProfile, roomName } from "./lib/people";
import { copyAndSay } from "./lib/share";
import { spaceRoomIds } from "./lib/spaces";
import { showToast } from "./lib/toast";
import { menuPoint, openContextMenu, openContextMenuAt, type MenuEntry, type MenuItem } from "./ContextMenu";
import { RoomAvatar } from "./Avatar";
import { openMenuDialog } from "./rooms/MenuDialogs";
import { userMenuItems } from "./UserActions";
import {
  ArrowDownIcon,
  AtIcon,
  BanIcon,
  BellIcon,
  BellOffIcon,
  ChatIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  GearIcon,
  HashIcon,
  HomeIcon,
  LayersIcon,
  LinkIcon,
  LogOutIcon,
  PencilIcon,
  PlusIcon,
  StarIcon,
  UnreadIcon,
  UserIcon,
  UserPlusIcon,
  VideoIcon,
} from "./icons";

type Config = {
  /** The room list, for what concerns several rooms. */
  rooms: () => RoomSummary[];
  onOpenRoom: (roomId: string) => void;
  /** An invitation was declined, or a request cancelled: there is nothing left to show. */
  onGone: (roomId: string) => void;
  /** Show the home of a space, not the room it was last on. */
  onOpenSpaceHome?: (spaceId: string) => void;
};
const UNSET: Config = { rooms: () => [], onOpenRoom: () => {}, onGone: () => {} };
let config = UNSET;

/** Chat gives the room list, and how to show a room. */
export function configureRoomMenu(c: Config) {
  config = c;
}

/** What the entries depend on, besides the room. */
export type RoomMenuContext = {
  /** Null when it isn't known (yet): entries that need it then show, and the backend decides. */
  info?: RoomMenuInfo | null;
  /** The same, once it arrives. */
  later?: Promise<RoomMenuInfo>;
  /** What was clicked: the profile opens beside it. */
  anchor?: Element | null;
};

const when = (shown: unknown, ...entries: MenuItem[]): MenuItem[] => (shown ? entries : []);

/** The groups under a title, separated. Empty ones don't show. */
function menu(title: string, ...groups: MenuItem[][]): MenuItem[] {
  const shown = groups.filter((g) => g.length > 0);
  return [{ heading: title }, ...shown.flatMap((g, i) => (i === 0 ? g : ["separator" as const, ...g]))];
}

// --- Notifications ------------------------------------------------------------

const PUSH_CHOICES: { mode: PushMode; label: string; icon: MenuEntry["icon"] }[] = [
  { mode: "all", label: "Every message", icon: () => <BellIcon size={18} /> },
  { mode: "mentions", label: "Mentions and keywords", icon: () => <AtIcon size={18} /> },
  { mode: "mute", label: "Nothing", icon: () => <BellOffIcon size={18} /> },
];

/** What the account's push rules do for one room, changeable here. */
async function pushChoices(roomId: string): Promise<MenuItem[]> {
  const { custom, effective } = await roomPushMode(roomId);
  const choice = (label: string, mode: PushMode | null, icon: MenuEntry["icon"]): MenuItem => ({
    label,
    icon,
    checked: custom === mode,
    failed: "Could not change the notifications",
    onClick: () => setRoomPushMode(roomId, mode),
  });
  const now = PUSH_CHOICES.find((c) => c.mode === effective)?.label ?? effective;
  return [
    choice(`Account default (${now.toLowerCase()})`, null, () => <GearIcon size={18} />),
    ...PUSH_CHOICES.map(({ label, mode, icon }) => choice(label, mode, icon)),
  ];
}

/** "until 3:15 PM" while muted for a time, "muted" while muted for good. */
function muteHint(id: string): string | undefined {
  const end = muteEnd(id);
  if (end === undefined) return undefined;
  return end >= MUTE_FOREVER ? "muted" : describeMute(end);
}

/** Mute on this device for a while or for good, or stop. */
function muteEntry(id: string, label: string, icon: MenuEntry["icon"]): MenuItem {
  if (isMutedNow(id)) {
    return {
      label: "Unmute",
      hint: muteHint(id),
      icon: () => <BellIcon size={18} />,
      failed: "Could not unmute",
      onClick: () => unmuteRoom(id),
    };
  }
  return {
    label,
    icon,
    items: MUTE_CHOICES.map(({ label, ms }) => ({
      label,
      failed: "Could not mute",
      onClick: () => muteRoom(id, ms),
    })),
  };
}

const notifications = (id: string): MenuItem => ({
  label: "Notifications",
  hint: muteHint(id),
  icon: () => (isMutedNow(id) ? <BellOffIcon size={18} /> : <BellIcon size={18} />),
  load: async () => {
    // As it is now: the list must not load again each time the clock ticks.
    const mute = untrack(() => muteEntry(id, "Mute for…", () => <ClockIcon size={18} />));
    // Muting belongs to this device: it doesn't depend on the account's rules.
    const levels = await pushChoices(id).catch((e): MenuItem[] => [
      { label: `Could not load: ${e}`, disabled: true, onClick: () => {} },
    ]);
    return [...levels, "separator", mute];
  },
});

// --- Entries several kinds share ------------------------------------------------

const isUnread = (r: RoomSummary) => r.marked_unread || r.unread_notifications > 0 || r.unread_mentions > 0;

function readState(room: RoomSummary): MenuItem {
  const unread = isUnread(room);
  return {
    label: unread ? "Mark as read" : "Mark as unread",
    icon: () => (unread ? <CheckIcon size={18} /> : <UnreadIcon size={18} />),
    failed: unread ? "Could not mark it as read" : "Could not mark it as unread",
    onClick: () => setRoomUnread(room.room_id, !unread),
  };
}

function tags({ room_id: id, favourite, low_priority }: RoomSummary): MenuItem[] {
  return [
    {
      label: "Favourite",
      icon: () => <StarIcon size={18} />,
      checked: favourite,
      failed: "Could not change the favourites",
      onClick: () => setRoomTag(id, favourite ? null : "favourite"),
    },
    {
      label: "Low priority",
      icon: () => <ArrowDownIcon size={18} />,
      checked: low_priority,
      failed: "Could not change the priority",
      onClick: () => setRoomTag(id, low_priority ? null : "low_priority"),
    },
  ];
}

const invite = (id: string): MenuItem => ({
  label: "Invite people",
  icon: () => <UserPlusIcon size={18} />,
  onClick: () => openDialog({ kind: "invite", roomId: id }),
});

const copyLink = (id: string, what: "room" | "space"): MenuItem => ({
  label: `Copy ${what} link`,
  icon: () => <LinkIcon size={18} />,
  failed: "Could not copy the link",
  onClick: async () => copyAndSay(await roomLink(id), "Link copied"),
});

const settings = (id: string, label: string): MenuItem => ({
  label,
  icon: () => <GearIcon size={18} />,
  onClick: () => openDialog({ kind: "settings", roomId: id }),
});

const leave = (id: string, label: string): MenuItem => ({
  label,
  icon: () => <LogOutIcon size={18} />,
  danger: true,
  onClick: () => openDialog({ kind: "leave", roomId: id }),
});

/** Move between the direct messages and the rooms, for this account only. */
const makeDirect = (id: string, direct: boolean): MenuItem => ({
  label: direct ? "Turn into a direct message" : "Turn into a room",
  icon: () => (direct ? <ChatIcon size={18} /> : <HashIcon size={18} />),
  failed: "Could not move it",
  onClick: async () => {
    await setRoomDirect(id, direct);
    showToast(direct ? "Moved to your direct messages" : "Moved to your rooms");
  },
});

// --- Add to space ----------------------------------------------------------------

/** The spaces we may change, ticked when the room is in. Those the list doesn't have yet are left out. */
function spaceChoices(room: RoomSummary, info: RoomMenuInfo): MenuItem[] {
  const all = config.rooms();
  return info.spaces
    .flatMap(({ room_id, contains }) => {
      const space = all.find((r) => r.room_id === room_id);
      return space ? [{ space, contains }] : [];
    })
    .sort((a, b) => roomName(a.space).localeCompare(roomName(b.space), undefined, { sensitivity: "base" }))
    .map(({ space, contains }) => ({
      label: roomName(space),
      icon: () => <RoomAvatar room={space} size={18} />,
      checked: contains,
      failed: contains ? "Could not take it out of the space" : "Could not add it to the space",
      onClick: async () => {
        await setSpaceChild(space.room_id, room.room_id, !contains);
        showToast(contains ? `Removed from ${roomName(space)}` : `Added to ${roomName(space)}`);
      },
    }));
}

function addToSpace(room: RoomSummary, { info, later }: RoomMenuContext): MenuItem[] {
  const look = { label: "Add to space", icon: () => <LayersIcon size={18} /> };
  if (info) {
    const items = spaceChoices(room, info);
    return when(items.length > 0, { ...look, items });
  }
  if (!later) return [];
  return [
    {
      ...look,
      load: async () => {
        const info = await later;
        const items = untrack(() => spaceChoices(room, info));
        return items.length > 0 ? items : [{ heading: "No space you can change" }];
      },
    },
  ];
}

// --- One list per kind -------------------------------------------------------------

function groupRoomMenu(room: RoomSummary, context: RoomMenuContext): MenuItem[] {
  const { room_id: id } = room;
  const { info } = context;
  return menu(
    roomName(room),
    [readState(room)],
    tags(room),
    [...when(info?.can_invite ?? true, invite(id)), copyLink(id, "room")],
    addToSpace(room, context),
    [notifications(id)],
    [settings(id, "Room settings"), ...when(info?.can_be_dm, makeDirect(id, true))],
    [leave(id, "Leave room")],
  );
}

function conversationMenu(room: RoomSummary, { info, anchor }: RoomMenuContext): MenuItem[] {
  const { room_id: id, dm_user: userId } = room;
  // Verifying and ignoring are the same as from the person's own menu.
  const person = userId
    ? userMenuItems(
        { userId, roomId: null, name: room.name },
        {
          rank: null,
          can_kick: false,
          can_ban: false,
          can_unban: false,
          can_remove_messages: false,
          assignable_ranks: [],
          ignored: !!info?.ignored,
          membership: null,
        },
      )
    : [];
  const personal = (...labels: string[]) =>
    person.filter((i) => i !== "separator" && "label" in i && labels.includes(i.label));
  return menu(
    roomName(room),
    [readState(room), ...tags(room)],
    when(
      userId,
      {
        label: "View profile",
        icon: () => <UserIcon size={18} />,
        onClick: () => openProfile(userId!, anchor ?? document.body),
      },
      {
        label: "Edit alias",
        icon: () => <PencilIcon size={18} />,
        onClick: () => openMenuDialog({ kind: "alias", userId: userId!, name: room.name }),
      },
      ...(info?.verified ? [] : personal("Verify")),
    ),
    [notifications(id)],
    [makeDirect(id, false)],
    [...personal("Ignore", "Stop ignoring"), leave(id, "Leave conversation")],
  );
}

function spaceMenu(space: RoomSummary, { info }: RoomMenuContext): MenuItem[] {
  const id = space.room_id;
  const inside = spaceRoomIds(config.rooms(), id);
  const unread = config
    .rooms()
    .filter((r) => inside.has(r.room_id) && !r.is_invite && !r.is_knocked && (isUnread(r) || r.unread_messages > 0));
  return menu(
    roomName(space),
    [
      {
        label: "Space home",
        icon: () => <HomeIcon size={18} />,
        onClick: () => config.onOpenSpaceHome?.(id),
      },
    ],
    when(unread.length > 0, {
      label: "Mark all as read",
      icon: () => <CheckIcon size={18} />,
      failed: "Could not mark every room as read",
      onClick: () => markAllRead(unread.map((r) => r.room_id)),
    }),
    [...when(info?.can_invite ?? true, invite(id)), copyLink(id, "space")],
    when(info?.can_edit_space, {
      label: "Add",
      icon: () => <PlusIcon size={18} />,
      items: [
        {
          label: "New room",
          icon: () => <HashIcon size={18} />,
          onClick: () => openDialog({ kind: "new-room", roomId: id }),
        },
        {
          label: "New video room",
          icon: () => <VideoIcon size={18} />,
          onClick: () => openDialog({ kind: "new-room", roomId: id, video: true }),
        },
        {
          label: "New space",
          icon: () => <LayersIcon size={18} />,
          onClick: () => openDialog({ kind: "new-space", roomId: id }),
        },
        {
          label: "Existing rooms",
          icon: () => <PlusIcon size={18} />,
          onClick: () => openDialog({ kind: "add-rooms", roomId: id }),
        },
      ],
    }),
    [muteEntry(id, "Mute", () => <BellOffIcon size={18} />)],
    [settings(id, "Space settings")],
    [leave(id, "Leave space")],
  );
}

/** A few rooms at a time. One that fails doesn't stop the others; the first reason is reported. */
async function markAllRead(ids: string[]) {
  const waiting = [...ids];
  const failures: unknown[] = [];
  const worker = async () => {
    for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
      await setRoomUnread(id, false).catch((e) => failures.push(e));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (failures.length > 0) throw failures[0];
}

function invitationMenu(room: RoomSummary): MenuItem[] {
  const id = room.room_id;
  return menu(
    roomName(room),
    [
      {
        label: "Accept",
        icon: () => <CheckIcon size={18} />,
        failed: "Could not accept the invitation",
        onClick: async () => {
          await acceptInvite(id);
          // A space is not a conversation: its home is what opens.
          if (room.is_space) config.onOpenSpaceHome?.(id);
          else config.onOpenRoom(id);
        },
      },
    ],
    [
      {
        label: "Decline",
        icon: () => <CloseIcon size={18} />,
        danger: true,
        failed: "Could not decline the invitation",
        onClick: async () => {
          await declineInvite(id);
          config.onGone(id);
        },
      },
      {
        label: "Decline and ignore sender",
        icon: () => <BanIcon size={18} />,
        danger: true,
        onClick: () => openMenuDialog({ kind: "decline-ignore", roomId: id, name: roomName(room) }),
      },
    ],
  );
}

function requestMenu(room: RoomSummary): MenuItem[] {
  const id = room.room_id;
  return menu(roomName(room), [
    {
      label: "Cancel request",
      icon: () => <CloseIcon size={18} />,
      danger: true,
      failed: "Could not cancel the request",
      onClick: async () => {
        await cancelKnock(id);
        config.onGone(id);
      },
    },
  ]);
}

/** The entries for a row of the room list, or a space. */
export function roomMenuItems(room: RoomSummary, context: RoomMenuContext = {}): MenuItem[] {
  if (room.is_invite) return invitationMenu(room);
  if (room.is_knocked) return requestMenu(room);
  if (room.is_space) return spaceMenu(room, context);
  return room.is_dm ? conversationMenu(room, context) : groupRoomMenu(room, context);
}

// --- Opening -------------------------------------------------------------------------

/**
 * How long the menu waits for what we may do in the room. The answer is read
 * from this device, in a few milliseconds. Past this, as while a big sync is
 * being stored, the menu opens without it, and stays as it opened: what we may
 * not do is then refused by the backend, and the spaces load in their submenu.
 */
const INFO_MS = 100;

/** Counts the menus asked for, so that one overtaken while it waits never opens. */
let turn = 0;

/** For `onContextMenu` on a room or a space. */
export async function openRoomMenu(e: MouseEvent, room: RoomSummary) {
  const mine = ++turn;
  // Both are gone once the event is over.
  const anchor = e.currentTarget as Element | null;
  const { x, y, keyboard } = menuPoint(e);
  if (room.is_invite || room.is_knocked) return openContextMenu(e, roomMenuItems(room));
  e.preventDefault();

  const later = roomMenuInfo(room.room_id);
  document.addEventListener("pointerdown", cancelRoomMenu, { capture: true, once: true });
  const info = await Promise.race([
    later.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), INFO_MS)),
  ]);
  if (mine !== turn) return;
  document.removeEventListener("pointerdown", cancelRoomMenu, true);
  openContextMenuAt(x, y, roomMenuItems(room, { info, later, anchor }), { keyboard });
}

/** Give up on a menu that is about to open: the user, or the account, moved on. */
export function cancelRoomMenu() {
  turn++;
}

/** Forget the account's rooms (when switching account). */
export function resetRoomMenu() {
  cancelRoomMenu();
  config = UNSET;
}
