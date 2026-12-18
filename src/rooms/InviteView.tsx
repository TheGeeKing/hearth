// Rooms we are not in yet: an invitation to answer, or a request we sent.
import { createMemo, Show } from "solid-js";
import { acceptInvite, cancelKnock, declineInvite, inviteDetails, type RoomSummary } from "../lib/api";
import { RoomAvatar } from "../Avatar";
import { aliasOf, roomName } from "../lib/people";
import { Async, useAction } from "../ui";

/** Shown instead of the timeline for rooms we're invited to. */
export function InviteView(props: {
  room: RoomSummary;
  onDeclined: () => void;
  /** We joined. A space is not shown as a chat: its home is. */
  onAccepted?: (room: RoomSummary) => void;
}) {
  const info = createMemo(() => inviteDetails(props.room.room_id));
  const { busy, error, run } = useAction();
  const inviter = () => {
    const { inviter_id: id, inviter_name: name } = info();
    // With no name to show, the whole ID: an invitation may come from a stranger.
    return (id && aliasOf(id)) || name || id || "Someone";
  };

  return (
    <section class="invite-view">
      <RoomAvatar room={props.room} size={72} />
      <h2>{roomName(props.room)}</h2>
      <p class="muted">
        <Async loading="Loading invite…" failed="Could not load the invite details">
          <strong>{inviter()}</strong>{" "}
          {info().is_dm
            ? "wants to chat with you."
            : `invited you to join this ${props.room.is_space ? "space" : "room"}.`}
          <Show when={info().inviter_id && info().inviter_id !== inviter()}>
            <br />
            <span class="small">{info().inviter_id}</span>
          </Show>
        </Async>
      </p>
      <div class="row">
        <button
          class="danger"
          disabled={busy()}
          onClick={async () => {
            await run(() => declineInvite(props.room.room_id));
            if (!error()) props.onDeclined();
          }}
        >
          Decline
        </button>
        {/* Once joined, the room list update swaps this view for the timeline. */}
        <button
          disabled={busy()}
          onClick={async () => {
            await run(() => acceptInvite(props.room.room_id));
            if (!error()) props.onAccepted?.(props.room);
          }}
        >
          {busy() ? "Joining…" : "Accept"}
        </button>
      </div>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </section>
  );
}

/** Shown instead of the timeline for a room we asked to join. */
export function KnockedView(props: { room: RoomSummary; onCancelled: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <section class="invite-view">
      <RoomAvatar room={props.room} size={72} />
      <h2>{roomName(props.room)}</h2>
      <p class="muted">
        You asked to join this {props.room.is_space ? "space" : "room"}. You'll get an invitation if the people in charge accept.
      </p>
      <div class="row">
        <button
          class="danger"
          disabled={busy()}
          onClick={async () => {
            await run(() => cancelKnock(props.room.room_id));
            if (!error()) props.onCancelled();
          }}
        >
          {busy() ? "Cancelling…" : "Cancel request"}
        </button>
      </div>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </section>
  );
}
