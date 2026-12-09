import { createSignal, For, Show } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { mediaUrl } from "./lib/api";
import { prefs, setPref } from "./lib/prefs";
import { avatarColor, initials } from "./lib/format";
import { HashIcon } from "./icons";
import { roomName } from "./lib/people";
import { roomMenuHandler } from "./RoomMenu";
import PresenceDot from "./PresenceDot";

/** "home" lists people, "rooms" lists group rooms, a space ID lists that space's rooms. */
export type View = "home" | "rooms" | `!${string}`;

export const isSpaceView = (view: View): view is `!${string}` => view.startsWith("!");

/** IDs of the rooms in a space, including those of its sub-spaces. */
export function spaceRoomIds(rooms: RoomSummary[], spaceId: string): Set<string> {
  const byId = new Map(rooms.map((r) => [r.room_id, r]));
  const found = new Set<string>();
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const child of byId.get(id)?.children ?? []) {
      if (byId.get(child)?.is_space) walk(child);
      else found.add(child);
    }
  };
  walk(spaceId);
  return found;
}

/**
 * Thumbnail size for room avatars: the largest place they're shown (the 48px
 * space rail), so the 32px room list reuses the same cached image.
 */
const AVATAR_SIZE = 48;

/** IDs of every room listed by some joined space. */
export function roomsInSpaces(rooms: RoomSummary[]): Set<string> {
  const ids = new Set<string>();
  for (const space of rooms) if (space.is_space) space.children.forEach((c) => ids.add(c));
  return ids;
}

/** A room or space avatar: the image when there is one, initials otherwise. */
export function RoomAvatar(props: { room: RoomSummary; class?: string }) {
  return (
    <Show
      when={props.room.avatar}
      fallback={
        <span class={props.class ?? "avatar"} style={{ background: avatarColor(props.room.room_id) }}>
          {initials(props.room.name)}
        </span>
      }
    >
      {(src) => (
        <img class={[props.class ?? "avatar", "avatar-img"]} src={mediaUrl(src(), { thumb: AVATAR_SIZE })} alt="" />
      )}
    </Show>
  );
}

type Props = {
  rooms: RoomSummary[];
  /** IDs of the rooms and spaces muted right now. */
  muted: Set<string>;
  view: View;
  selected: string | null;
  onSelect: (roomId: string) => void;
};

const [roomDrag, setRoomDrag] = createSignal<{ id: string; over: number; section: string } | null>(null);
let justDragged = false;

/** Drag a room within its list (custom sort). Pointer events: file drops take the webview's own drag. */
function startRoomDrag(e: PointerEvent, id: string, section: string, ids: () => string[]) {
  if (e.button !== 0 || prefs().roomSort !== "custom") return;
  const startY = e.clientY;
  let active = false;
  const slots = () =>
    [...document.querySelectorAll<HTMLElement>("[data-room-id]")].filter((el) => el.dataset.section === section);
  const slotAt = (y: number) => {
    const found = slots().findIndex((el) => {
      const r = el.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return found < 0 ? slots().length : found;
  };
  const move = (ev: PointerEvent) => {
    if (!active && Math.abs(ev.clientY - startY) > 6) active = true;
    if (active) setRoomDrag({ id, over: slotAt(ev.clientY), section });
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    setRoomDrag(null);
    if (!active) return;
    justDragged = true;
    setTimeout(() => (justDragged = false), 0);
    const list = ids();
    const from = list.indexOf(id);
    const over = slotAt(ev.clientY);
    list.splice(from, 1);
    list.splice(over > from ? over - 1 : over, 0, id);
    // Rooms of this list first, in their new order; the rest keep their places.
    setPref("roomOrder", [...list, ...prefs().roomOrder.filter((r) => !list.includes(r))]);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

function Section(props: Props & { title: string; filter: (r: RoomSummary) => boolean }) {
  const unreadNow = (r: RoomSummary) =>
    !props.muted.has(r.room_id) && (r.unread_notifications > 0 || r.marked_unread);
  const rooms = () => {
    const list = props.rooms.filter(props.filter);
    const recent = (a: RoomSummary, b: RoomSummary) => (b.last_activity ?? 0) - (a.last_activity ?? 0);
    switch (prefs().roomSort) {
      case "az":
        return list.sort((a, b) => roomName(a).localeCompare(roomName(b), undefined, { sensitivity: "base" }));
      case "custom": {
        const order = prefs().roomOrder;
        const rank = (r: RoomSummary) => {
          const i = order.indexOf(r.room_id);
          return i < 0 ? order.length : i;
        };
        // Not placed yet: after the placed ones, newest first.
        return list.sort((a, b) => rank(a) - rank(b) || recent(a, b));
      }
      case "unread":
        return list.sort((a, b) => Number(unreadNow(b)) - Number(unreadNow(a)) || recent(a, b));
      default:
        return list.sort(recent);
    }
  };
  return (
    <Show when={rooms().length > 0}>
      <h3 class="room-section">{props.title}</h3>
      <For each={rooms()}>
        {(room, index) => {
          const muted = () => props.muted.has(room.room_id);
          const unread = () => (muted() ? 0 : room.unread_notifications || (room.marked_unread ? 1 : 0));
          const usesAvatar = () => room.is_dm || room.is_invite;
          return (
            <button
              class={["room-item", {
                selected: props.selected === room.room_id,
                unread: unread() > 0 || room.is_invite,
                channel: !usesAvatar(),
                muted: muted(),
                dragging: roomDrag()?.id === room.room_id,
                "drop-before": roomDrag()?.section === props.title && roomDrag()?.over === index(),
                "drop-after":
                  roomDrag()?.section === props.title &&
                  roomDrag()?.over === rooms().length &&
                  index() === rooms().length - 1,
              }]}
              data-room-id={room.room_id}
              data-section={props.title}
              onPointerDown={(e) => startRoomDrag(e, room.room_id, props.title, () => rooms().map((r) => r.room_id))}
              onDragStart={(e) => e.preventDefault()}
              onClick={() => !justDragged && props.onSelect(room.room_id)}
              onContextMenu={(e) => {
                if (!room.is_invite) roomMenuHandler(room.room_id, roomName(room), room)(e);
              }}
              title={room.room_id}
            >
              <Show
                when={usesAvatar()}
                fallback={
                  <span class="channel-icon">
                    <HashIcon size={20} />
                  </span>
                }
              >
                <span class="presence-wrap">
                  <RoomAvatar room={room} />
                  <Show when={room.dm_user && !room.is_invite}>
                    <PresenceDot userId={room.dm_user!} />
                  </Show>
                </span>
              </Show>
              <span class="room-name">{roomName(room)}</span>
              <Show when={!muted() && (room.unread_mentions > 0 || (room.is_dm && room.unread_notifications > 0))}>
                <span class="badge mention">{room.unread_mentions || room.unread_notifications}</span>
              </Show>
            </button>
          );
        }}
      </For>
    </Show>
  );
}

export default function RoomList(props: Props) {
  const inSpace = () => (isSpaceView(props.view) ? spaceRoomIds(props.rooms, props.view) : null);
  /** In the Rooms view, optionally leave out rooms that live in a space. */
  const groupRoom = (r: RoomSummary, inSpaces: Set<string>) =>
    !r.is_invite && !r.is_space && !r.is_dm && !(prefs().hideSpaceRooms && inSpaces.has(r.room_id));
  const visible = () => {
    const space = inSpace();
    const inSpaces = roomsInSpaces(props.rooms);
    return props.rooms.filter((r) =>
      space
        ? space.has(r.room_id)
        : props.view === "rooms"
          ? r.is_invite || groupRoom(r, inSpaces)
          : !r.is_space && (r.is_invite || r.is_dm),
    );
  };
  /** Rooms with no tag, which stay in their usual section. */
  const plain = (r: RoomSummary) => !r.favourite && !r.low_priority && !r.is_knocked;
  const inView = (r: RoomSummary) => !r.is_invite && visible().some((v) => v.room_id === r.room_id);
  return (
    <nav class="room-list">
      <Show when={!isSpaceView(props.view)}>
        <Section {...props} title="Invites" filter={(r) => r.is_invite} />
      </Show>
      <Section {...props} title="Requests sent" filter={(r) => r.is_knocked && inView(r)} />
      <Section {...props} title="Favourites" filter={(r) => r.favourite && inView(r)} />
      <Show when={props.view === "home"}>
        <Section {...props} title="Direct messages" filter={(r) => !r.is_invite && !r.is_space && r.is_dm && plain(r)} />
      </Show>
      <Show when={inSpace()}>
        {(space) => (
          <>
            <Section {...props} title="Invites" filter={(r) => r.is_invite && space().has(r.room_id)} />
            <Section {...props} title="Rooms" filter={(r) => !r.is_invite && !r.is_space && space().has(r.room_id) && plain(r)} />
          </>
        )}
      </Show>
      <Show when={props.view === "rooms"}>
        <Section
          {...props}
          title="Text rooms"
          filter={(r) => groupRoom(r, roomsInSpaces(props.rooms)) && plain(r)}
        />
      </Show>
      <Section {...props} title="Low priority" filter={(r) => r.low_priority && inView(r)} />
      <Show when={props.rooms.length === 0}>
        <p class="muted pad">Loading rooms…</p>
      </Show>
      <Show when={props.rooms.length > 0 && visible().length === 0}>
        <p class="muted pad small">
          {props.view === "home"
            ? "No direct messages yet."
            : isSpaceView(props.view)
              ? "You haven't joined any room of this space."
              : "You're not in any rooms yet."}
        </p>
      </Show>
    </nav>
  );
}
