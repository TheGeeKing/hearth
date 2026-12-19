import { createSignal, For, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import type { RoomSummary } from "./lib/api";
import { splitLinks } from "./lib/links";
import { openProfile, roomName } from "./lib/people";
import { describeAgo, presenceOf, watchPresence } from "./lib/presence";
import { BareLink } from "./Message";
import { BackCloses, Modal } from "./ui";
import { isAndroid } from "./lib/platform";
import PresenceDot from "./PresenceDot";
import "./styles/finding.css";
import { callProblem, callRoomId, openCall } from "./CallFrame";
import { openRoomMenu } from "./RoomMenu";
import { ArrowLeftIcon, AtIcon, GearIcon, MoreVerticalIcon, HashIcon, LockIcon, PinIcon, SearchIcon, UserPlusIcon, UsersIcon, VideoIcon } from "./icons";

/** Who the other person of a DM is for now. */
function PresenceLine(props: { userId: string }) {
  watchPresence(() => [props.userId]);
  const text = () => {
    const p = presenceOf(props.userId);
    if (!p) return "";
    if (p.state === "online") return "Online";
    if (p.state === "away") return "Away";
    return p.last_active_ago === null ? "" : `Seen ${describeAgo(p.last_active_ago)}`;
  };
  return (
    <Show when={text()}>
      <span class="header-presence small muted" role="status">
        <PresenceDot userId={props.userId} />
        {text()}
      </span>
    </Show>
  );
}

/** The whole topic of a room, which the header cuts. Text only, with its links. */
function TopicDialog(props: { room: RoomSummary; onClose: () => void }) {
  return (
    <Modal title={`About ${roomName(props.room)}`} onClose={props.onClose}>
      <p class="topic-full">
        <For each={splitLinks(props.room.topic ?? "")}>
          {(part) =>
            typeof part === "string" ? (
              part
            ) : (
              <BareLink url={part.url} onOpenProfile={(userId, anchor) => openProfile(userId, anchor, props.room.room_id)} />
            )
          }
        </For>
      </p>
      <div class="modal-actions">
        <button onClick={props.onClose}>Close</button>
      </div>
    </Modal>
  );
}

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
  /** We may invite people. */
  canInvite: boolean;
  onInvite: () => void;
  onRoomSettings: () => void;
  /** On a phone: back to the list of rooms. */
  onBack?: () => void;
  /** Something went wrong that the room should say. */
  onError: (message: string) => void;
}) {
  const roomId = () => props.room.room_id;
  const name = () => roomName(props.room);
  const [topicOpen, setTopicOpen] = createSignal(false);
  /** On a phone most actions are in a sheet that "More" opens. */
  const [moreOpen, setMoreOpen] = createSignal(false);
  /** Without the word "encrypted" read from a room that may not be known yet. */
  const locked = () => props.room.encrypted && props.room.encryption_known;
  /** People count beside the name, for rooms; DMs show presence instead. */
  const showsCount = () => !props.room.dm_user && props.room.member_count > 0;
  return (
    <header class="timeline-header">
      <Show when={props.onBack}>
        <button class="icon-button mobile-back" title="Back to rooms" aria-label="Back to rooms" onClick={() => props.onBack?.()}>
          <ArrowLeftIcon size={22} />
        </button>
      </Show>
      <span class="header-icon">
        <Show
          when={props.room.is_dm}
          fallback={
            <Show when={props.room.is_video_room} fallback={<HashIcon size={22} />}>
              <VideoIcon size={22} />
            </Show>
          }
        >
          <AtIcon size={22} />
        </Show>
      </span>
      {/* The room's menu (leave, notifications, settings) is here too, as in the list. */}
      <div class="header-title" onContextMenu={(e) => void openRoomMenu(e, props.room)}>
        <Show when={props.room.dm_user} fallback={<h2>{name()}</h2>}>
          {(userId) => (
            <h2>
              <button class="user-link" title={userId()} onClick={(e) => openProfile(userId(), e.currentTarget, roomId())}>
                {name()}
              </button>
            </h2>
          )}
        </Show>
        <Show when={locked()}>
          <span class="header-lock" title="End-to-end encrypted" role="img" aria-label="End-to-end encrypted">
            <LockIcon size={14} />
          </span>
        </Show>
        <Show when={props.room.dm_user} fallback={
          <Show when={props.room.member_count > 0}>
            <button
              class={["header-members small muted", { active: props.membersOpen }]}
              title="Member list"
              aria-label={`Member list, ${props.room.member_count} ${props.room.member_count === 1 ? "person" : "people"}`}
              aria-pressed={props.membersOpen ? "true" : "false"}
              onClick={() => props.onToggleMembers()}
            >
              <UsersIcon size={14} />
              {props.room.member_count}
            </button>
          </Show>
        }>
          {(userId) => <PresenceLine userId={userId()} />}
        </Show>
        <Show when={props.room.topic}>
          {(topic) => (
            <button class="header-topic small muted" title="Show the whole topic" onClick={() => setTopicOpen(true)}>
              {topic()}
            </button>
          )}
        </Show>
      </div>
      <Show when={moreOpen()}>
        <div class="more-backdrop" onClick={() => setMoreOpen(false)} />
        <BackCloses onClose={() => setMoreOpen(false)} />
      </Show>
      <div class={["header-actions", { "more-open": moreOpen() }]} onClick={() => setMoreOpen(false)}>
        <button
          class={["icon-button keep", { active: callRoomId() === roomId() }]}
          title={callProblem() || (props.room.is_video_room ? "Join the call" : "Start or join a call")}
          onClick={async () => {
            await openCall(roomId(), props.room.is_video_room);
            if (callProblem()) props.onError(callProblem());
          }}
        >
          <VideoIcon size={20} />
        </button>
        <button
          class={["icon-button keep", { active: props.searchOpen }]}
          title={isAndroid ? "Search messages" : "Search messages (Ctrl+F)"}
          onClick={() => props.onToggleSearch()}
        >
          <SearchIcon size={20} />
        </button>
        <button class={["icon-button", { active: props.pinsOpen }]} title="Pinned messages" onClick={() => props.onTogglePins()}>
          <PinIcon size={20} />
        </button>
        {/* The count beside the name does this for rooms. */}
        <Show when={!showsCount()}>
          <button
            class={["icon-button", { active: props.membersOpen }]}
            title="Member list"
            aria-pressed={props.membersOpen ? "true" : "false"}
            onClick={() => props.onToggleMembers()}
          >
            <UsersIcon size={20} />
          </button>
        </Show>
        <button
          class="icon-button"
          title={props.room.is_dm ? "Conversation settings" : "Room settings"}
          onClick={() => props.onRoomSettings()}
        >
          <GearIcon size={20} />
        </button>
        <Show when={props.canInvite}>
          <button class="icon-button" title="Invite people" onClick={() => props.onInvite()}>
            <UserPlusIcon />
          </button>
        </Show>
        <button
          class="icon-button keep more-button"
          title="Room actions"
          aria-label="Room actions"
          onClick={(e) => {
            e.stopPropagation();
            setMoreOpen(true);
          }}
        >
          <MoreVerticalIcon size={22} />
        </button>
      </div>
      <Show when={topicOpen()}>
        {/* Out of the header, whose own layer would keep the window under the panels. */}
        <Portal>
          <TopicDialog room={props.room} onClose={() => setTopicOpen(false)} />
        </Portal>
      </Show>
    </header>
  );
}
