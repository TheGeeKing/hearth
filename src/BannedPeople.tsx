// The people banned from a room, with why and by whom. Used in the members
// panel and as a tab of the room settings.
import { createMemo, For, Show } from "solid-js";
import { listBanned, userPermissions, type BannedPerson } from "./lib/api";
import { userName } from "./lib/people";
import { UserAvatar } from "./Avatar";
import { askModeration, memberChanges } from "./UserActions";
import { Async } from "./ui";

/** The banned of a room, read again after anything changed who is in it. */
export function createBanned(roomId: () => string, alsoWhen: () => unknown = () => 0) {
  const banned = createMemo(() => {
    memberChanges();
    // Something the app did is read right away, before the sync brought it: the room's own news
    // (its member count changing) reads it again.
    alsoWhen();
    return listBanned(roomId());
  });
  // Everyone is judged by the same levels: the first person stands for all.
  const mayUnban = createMemo(async () => {
    const [first] = banned();
    return first ? userPermissions(roomId(), first.user_id).then((p) => p.can_unban, () => false) : false;
  });
  return { banned, mayUnban };
}

const nameOf = (p: BannedPerson) => userName(p.user_id, p.display_name);

export default function BannedPeople(props: { roomId: string; roomName?: string }) {
  const { banned, mayUnban } = createBanned(() => props.roomId);
  return (
    <Async loading={<p class="muted small">Loading…</p>} failed="Could not load the banned people">
      <For each={banned()} keyed={(p) => p.user_id} fallback={<p class="muted small">Nobody is banned here.</p>}>
        {(person) => (
          <div class="banned">
            <UserAvatar userId={person().user_id} name={person().display_name} src={person().avatar} size={32} />
            <span class="banned-text">
              <strong>{nameOf(person())}</strong>
              <span class="muted small">{person().user_id}</span>
              <Show when={person().reason}>
                <span class="small">Reason: {person().reason}</span>
              </Show>
              <Show when={person().banned_by}>
                {(by) => <span class="muted small">Banned by {userName(by(), person().banned_by_name)}</span>}
              </Show>
            </span>
            <Show when={mayUnban()}>
              <button
                aria-label={`Unban ${nameOf(person())}`}
                onClick={() =>
                  askModeration("unban", {
                    userId: person().user_id,
                    roomId: props.roomId,
                    name: person().display_name ?? undefined,
                    roomName: props.roomName,
                  })
                }
              >
                Unban
              </button>
            </Show>
          </div>
        )}
      </For>
    </Async>
  );
}
