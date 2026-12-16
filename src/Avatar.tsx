// The round picture of a person or a room, or their initials on a colour.
// Both come from `identityOf`, so someone looks the same wherever they show.
import { Show } from "solid-js";
import { mediaUrl, type RoomSummary } from "./lib/api";
import { avatarColor } from "./lib/format";
import { identityOf, type Identity } from "./lib/people";
import "./styles/avatar.css";

/** The space rail shows rooms at 48px: smaller ones reuse its cached picture. */
const ROOM_THUMB = 48;
/** Same for the many places that show people at 32px or less. */
const USER_THUMB = 32;

function Avatar(props: { who: Identity; size: number; thumb: number; empty?: boolean; class?: string }) {
  return (
    <span
      class={["avatar", props.class, { "avatar-empty": props.empty }]}
      style={{ "--avatar-size": `${props.size}px`, background: avatarColor(props.who.colorKey) }}
    >
      <Show when={props.who.src} fallback={props.who.initials}>
        {(src) => <img class="avatar-fill" src={mediaUrl(src(), { thumb: Math.max(props.size, props.thumb) })} alt="" />}
      </Show>
    </span>
  );
}

/**
 * A person. `name` is their display name, when the caller knows it. Without
 * `src`, their picture is the one learned from the rooms, if any; `null` says
 * they have none.
 */
export function UserAvatar(props: {
  userId: string;
  name?: string | null;
  src?: string | null;
  size: number;
  class?: string;
}) {
  const who = () => identityOf({ userId: props.userId, name: props.name, src: props.src });
  return <Avatar who={who()} size={props.size} thumb={USER_THUMB} class={props.class} />;
}

/** A room, a space or a DM. `src` replaces the picture of the room list; `null` removes it. */
export function RoomAvatar(props: { room: RoomSummary; src?: string | null; size: number; class?: string }) {
  const who = () => {
    const id = identityOf(props.room);
    return props.src === undefined ? id : { ...id, src: props.src };
  };
  return <Avatar who={who()} size={props.size} thumb={ROOM_THUMB} empty={props.room.is_empty} class={props.class} />;
}
