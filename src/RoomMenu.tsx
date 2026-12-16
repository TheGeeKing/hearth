// What can be done with a room or a space of the list, as menu entries.
import { roomPushMode, setRoomPushMode, setRoomTag, setRoomUnread, type PushMode, type RoomSummary } from "./lib/api";
import { describeMute, isMutedNow, MUTE_CHOICES, muteEnd, muteRoom, unmuteRoom } from "./lib/mute";
import { openDialog } from "./lib/dialogs";
import { roomName } from "./lib/people";
import { openContextMenu, type MenuItem } from "./ContextMenu";
import { ArrowDownIcon, BellIcon, BellOffIcon, CheckIcon, GearIcon, StarIcon } from "./icons";

const PUSH_CHOICES: { mode: PushMode; label: string }[] = [
  { mode: "all", label: "Every message" },
  { mode: "mentions", label: "Mentions and keywords" },
  { mode: "mute", label: "Nothing" },
];

/** What the account's push rules do for one room, changeable here. */
async function pushChoices(roomId: string): Promise<MenuItem[]> {
  const { custom, effective } = await roomPushMode(roomId);
  const choice = (label: string, mode: PushMode | null): MenuItem => ({
    label,
    checked: custom === mode,
    failed: "Could not change the notifications",
    onClick: () => setRoomPushMode(roomId, mode),
  });
  const now = PUSH_CHOICES.find((c) => c.mode === effective)?.label ?? effective;
  return [
    choice(`Account default (${now.toLowerCase()})`, null),
    ...PUSH_CHOICES.map(({ label, mode }) => choice(label, mode)),
  ];
}

/** Mute on this device, for a while or for good. */
function muteItems(room: RoomSummary): MenuItem[] {
  const id = room.room_id;
  if (isMutedNow(id)) {
    return [
      { heading: `Muted ${describeMute(muteEnd(id) ?? 0)}` },
      {
        label: "Unmute",
        icon: () => <BellIcon size={18} />,
        failed: "Could not unmute",
        onClick: () => unmuteRoom(id),
      },
    ];
  }
  return [
    {
      label: `Mute ${roomName(room)}`,
      icon: () => <BellOffIcon size={18} />,
      items: MUTE_CHOICES.map(({ label, ms }) => ({
        label,
        failed: "Could not mute",
        onClick: () => muteRoom(id, ms),
      })),
    },
  ];
}

/** The entries for a room, a DM or a space. */
export function roomMenuItems(room: RoomSummary): MenuItem[] {
  const id = room.room_id;
  if (room.is_space) {
    return [
      {
        label: "Space settings",
        icon: () => <GearIcon size={18} />,
        onClick: () => openDialog({ kind: "settings", roomId: id }),
      },
      "separator",
      ...muteItems(room),
    ];
  }
  const items: MenuItem[] = [];
  if (room.marked_unread || room.unread_notifications > 0) {
    items.push(
      {
        label: "Mark as read",
        icon: () => <CheckIcon size={18} />,
        failed: "Could not mark the room as read",
        onClick: () => setRoomUnread(id, false),
      },
      "separator",
    );
  }
  const { favourite, low_priority } = room;
  items.push(
    {
      label: favourite ? "Remove from favourites" : "Add to favourites",
      icon: () => <StarIcon size={18} />,
      failed: "Could not change the favourites",
      onClick: () => setRoomTag(id, favourite ? null : "favourite"),
    },
    {
      label: low_priority ? "Remove from low priority" : "Move to low priority",
      icon: () => <ArrowDownIcon size={18} />,
      failed: "Could not change the priority",
      onClick: () => setRoomTag(id, low_priority ? null : "low_priority"),
    },
    "separator",
    { label: "Notify me about", icon: () => <BellIcon size={18} />, load: () => pushChoices(id) },
    ...muteItems(room),
  );
  return items;
}

/** For `onContextMenu` on a room or a space. */
export const openRoomMenu = (e: MouseEvent, room: RoomSummary) => openContextMenu(e, roomMenuItems(room));
