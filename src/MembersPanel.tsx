import { createMemo, Errored, For, Loading } from "solid-js";
import { listRoomMembers } from "./lib/api";
import { userName } from "./lib/people";
import { CloseIcon, UsersIcon } from "./icons";
import { UserAvatar } from "./Avatar";
import PresenceDot from "./PresenceDot";
import { Async } from "./ui";
import { watchPresence } from "./lib/presence";

/** The side panel listing a room's members. Clicking one opens their profile. */
export default function MembersPanel(props: {
  roomId: string;
  onOpenProfile: (userId: string, anchor: Element) => void;
  onClose: () => void;
}) {
  const data = createMemo(() => listRoomMembers(props.roomId));
  const list = () =>
    [...data().members].sort((a, b) =>
      userName(a.user_id, a.display_name).localeCompare(userName(b.user_id, b.display_name), undefined, {
        sensitivity: "base",
      }),
    );
  watchPresence(() => list().map((m) => m.user_id));
  return (
    <aside class="thread-panel" aria-label="Members">
      <header class="thread-header">
        <span class="header-icon">
          <UsersIcon size={20} />
        </span>
        <strong class="thread-title">
          <Errored fallback="Members">
            <Loading fallback="Members">Members — {list().length}</Loading>
          </Errored>
        </strong>
        <button class="icon-button" title="Close" onClick={() => props.onClose()}>
          <CloseIcon />
        </button>
      </header>
      <div class="thread-scroll">
        <Async failed="Couldn't load the member list">
        <For each={list()}>
          {(m) => (
            <button class="member-item" onClick={(e) => props.onOpenProfile(m.user_id, e.currentTarget)}>
              <span class="presence-wrap">
                <UserAvatar userId={m.user_id} name={m.display_name} src={m.avatar} size={32} />
                <PresenceDot userId={m.user_id} />
              </span>
              <span class="member-text">
                <strong>{userName(m.user_id, m.display_name)}</strong>
                <span class="muted small">{m.user_id}</span>
              </span>
            </button>
          )}
        </For>
        </Async>
      </div>
    </aside>
  );
}
