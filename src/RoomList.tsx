import { For, Show } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { avatarColor, initials } from "./lib/format";

type Props = {
  rooms: RoomSummary[];
  selected: string | null;
  onSelect: (roomId: string) => void;
};

function Section(props: Props & { title: string; filter: (r: RoomSummary) => boolean }) {
  const rooms = () => props.rooms.filter(props.filter);
  return (
    <Show when={rooms().length > 0}>
      <h3 class="room-section">{props.title}</h3>
      <For each={rooms()}>
        {(room) => {
          const unread = () => room.unread_notifications || (room.marked_unread ? 1 : 0);
          return (
            <button
              class="room-item"
              classList={{ selected: props.selected === room.room_id, unread: unread() > 0 }}
              onClick={() => props.onSelect(room.room_id)}
              title={room.room_id}
            >
              <span class="avatar" style={{ background: avatarColor(room.room_id) }}>
                {initials(room.name)}
              </span>
              <span class="room-name">{room.name}</span>
              <Show when={unread() > 0}>
                <span class="badge" classList={{ mention: room.unread_mentions > 0 }}>
                  {room.unread_notifications || ""}
                </span>
              </Show>
            </button>
          );
        }}
      </For>
    </Show>
  );
}

export default function RoomList(props: Props) {
  return (
    <nav class="room-list">
      <Section {...props} title="Invites" filter={(r) => r.is_invite} />
      <Section {...props} title="People" filter={(r) => !r.is_invite && r.is_dm} />
      <Section {...props} title="Rooms" filter={(r) => !r.is_invite && !r.is_dm} />
      <Show when={props.rooms.length === 0}>
        <p class="muted pad">Loading rooms…</p>
      </Show>
    </nav>
  );
}
