import { Show } from "solid-js";
import type { RoomSummary } from "./lib/api";
import { openProfile, roomName } from "./lib/people";
import { callProblem, callRoomId, openCall } from "./CallFrame";
import { AtIcon, GearIcon, HashIcon, LogOutIcon, PinIcon, SearchIcon, UserPlusIcon, UsersIcon, VideoIcon } from "./icons";

/** The bar above a room: its name, and what can be done with it. */
export default function RoomHeader(props: {
  room: RoomSummary;
  /** Which side panel is open. */
  searchOpen: boolean;
  pinsOpen: boolean;
  membersOpen: boolean;
  onToggleSearch: () => void;
  onTogglePins: () => void;
  onToggleMembers: () => void;
  onInvite: () => void;
  onLeave: () => void;
  onRoomSettings: () => void;
  /** Something went wrong that the room should say. */
  onError: (message: string) => void;
}) {
  const roomId = () => props.room.room_id;
  const name = () => roomName(props.room);
  return (
    <header class="timeline-header">
      <span class="header-icon">
        <Show when={props.room.is_dm} fallback={<HashIcon size={22} />}>
          <AtIcon size={22} />
        </Show>
      </span>
      <Show when={props.room.dm_user} fallback={<h2>{name()}</h2>}>
        {(userId) => (
          <h2>
            <button class="user-link" title={userId()} onClick={(e) => openProfile(userId(), e.currentTarget, roomId())}>
              {name()}
            </button>
          </h2>
        )}
      </Show>
      <div class="header-actions">
        <button
          class={["icon-button", { active: callRoomId() === roomId() }]}
          title={callProblem() || "Start or join a call"}
          onClick={async () => {
            await openCall(roomId());
            if (callProblem()) props.onError(callProblem());
          }}
        >
          <VideoIcon size={20} />
        </button>
        <button
          class={["icon-button", { active: props.searchOpen }]}
          title="Search messages (Ctrl+F)"
          onClick={() => props.onToggleSearch()}
        >
          <SearchIcon size={20} />
        </button>
        <button class={["icon-button", { active: props.pinsOpen }]} title="Pinned messages" onClick={() => props.onTogglePins()}>
          <PinIcon size={20} />
        </button>
        <button class={["icon-button", { active: props.membersOpen }]} title="Member list" onClick={() => props.onToggleMembers()}>
          <UsersIcon size={20} />
        </button>
        <button
          class="icon-button"
          title={props.room.is_dm ? "Conversation settings" : "Room settings"}
          onClick={() => props.onRoomSettings()}
        >
          <GearIcon size={20} />
        </button>
        <Show when={!props.room.is_dm}>
          <button class="icon-button" title="Invite people" onClick={() => props.onInvite()}>
            <UserPlusIcon />
          </button>
        </Show>
        <button
          class="icon-button"
          title={props.room.is_dm ? "Leave conversation" : "Leave room"}
          onClick={() => props.onLeave()}
        >
          <LogOutIcon />
        </button>
      </div>
    </header>
  );
}
