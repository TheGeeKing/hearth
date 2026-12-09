import { For, Show } from "solid-js";
import { createQuery } from "./lib/query";
import { listRoomMembers, mediaUrl } from "./lib/api";
import { avatarColor, initials } from "./lib/format";
import { userName } from "./lib/people";
import { CloseIcon, UsersIcon } from "./icons";
import PresenceDot from "./PresenceDot";
import { watchPresence } from "./lib/presence";

/** The side panel listing a room's members. Clicking one opens their profile. */
export default function MembersPanel(props: {
  roomId: string;
  onOpenProfile: (userId: string, anchor: Element) => void;
  onClose: () => void;
}) {
  const [data] = createQuery(() => props.roomId, listRoomMembers);
  const list = () =>
    [...(data()?.members ?? [])].sort((a, b) =>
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
        <strong class="thread-title">Members{data() ? ` — ${list().length}` : ""}</strong>
        <button class="icon-button" title="Close" onClick={props.onClose}>
          <CloseIcon />
        </button>
      </header>
      <div class="thread-scroll">
        <Show when={data.error}>
          <p class="error small pad">Couldn't load the member list.</p>
        </Show>
        <For each={list()}>
          {(m) => (
            <button class="member-item" onClick={(e) => props.onOpenProfile(m.user_id, e.currentTarget)}>
              <span class="avatar member-avatar" style={{ background: avatarColor(m.user_id) }}>
                <Show when={m.avatar} fallback={initials(userName(m.user_id, m.display_name))}>
                  {(src) => <img class="avatar-fill" src={mediaUrl(src(), { thumb: 32 })} alt="" />}
                </Show>
                <PresenceDot userId={m.user_id} />
              </span>
              <span class="member-text">
                <strong>{userName(m.user_id, m.display_name)}</strong>
                <span class="muted small">{m.user_id}</span>
              </span>
            </button>
          )}
        </For>
      </div>
    </aside>
  );
}
