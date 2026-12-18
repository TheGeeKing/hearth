import { createMemo, Show } from "solid-js";
import { RoomAvatar } from "./Avatar";
import { roomSettings, type RoomSummary } from "./lib/api";
import { roomName } from "./lib/people";
import { Async } from "./ui";
import { UserPlusIcon } from "./icons";
import "./styles/finding.css";

/** Whether the topic may be added by us: the room settings say so. Not knowing it leaves the button out. */
function AddTopic(props: { roomId: string; onClick: () => void }) {
  const can = createMemo(() => roomSettings(props.roomId).then((s) => s.can_edit_topic, () => false));
  return (
    <Async>
      <Show when={can()}>
        <button onClick={props.onClick}>Add a topic</button>
      </Show>
    </Async>
  );
}

/** Above the first message of a room, once the start of its history is reached. */
export default function RoomStart(props: {
  room: RoomSummary;
  canInvite: boolean;
  onInvite: () => void;
  /** Where the topic is set. */
  onRoomSettings: () => void;
}) {
  const name = () => roomName(props.room);
  return (
    <div class="timeline-start">
      <RoomAvatar room={props.room} size={72} />
      <h3>{props.room.is_dm ? name() : `#${name()}`}</h3>
      <p class="muted">
        This is the start of
        {props.room.is_dm ? ` your conversation with ${name()}.` : ` #${name()}.`}
      </p>
      <Show when={props.room.topic}>{(topic) => <p class="timeline-start-topic">{topic()}</p>}</Show>
      <div class="timeline-start-actions">
        <Show when={props.canInvite}>
          <button onClick={props.onInvite}>
            <UserPlusIcon size={16} /> Invite people
          </button>
        </Show>
        <Show when={!props.room.topic && !props.room.is_dm}>
          <AddTopic roomId={props.room.room_id} onClick={props.onRoomSettings} />
        </Show>
      </div>
    </div>
  );
}
