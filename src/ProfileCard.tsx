import { createResource, createSignal, onCleanup, onMount, Show } from "solid-js";
import { getUserProfile, mediaUrl, startDm } from "./lib/api";
import { avatarColor, initials } from "./lib/format";
import { closeProfile, localpart, notes, saveUserNote, type ProfileTarget } from "./lib/people";
import { useAction } from "./ui";

const CARD_WIDTH = 300;
const MARGIN = 8;

/**
 * A user's profile next to what was clicked: avatar, names, MXID, and the
 * private alias and note. "Message" opens (or starts) a DM with them.
 */
export default function ProfileCard(props: {
  target: ProfileTarget;
  ownUserId: string;
  onOpenRoom: (roomId: string) => void;
}) {
  const userId = props.target.userId;
  const [profile] = createResource(() => getUserProfile(userId, props.target.roomId));
  const saved = () => notes[userId] ?? {};
  const [alias, setAlias] = createSignal(saved().alias ?? "");
  const [note, setNote] = createSignal(saved().note ?? "");
  const save = useAction();
  const dm = useAction();
  const isMe = userId === props.ownUserId;
  let card!: HTMLDivElement;

  const displayName = () => profile()?.display_name ?? localpart(userId);
  const dirty = () => alias().trim() !== (saved().alias ?? "") || note().trim() !== (saved().note ?? "");

  // Beside the anchor (right side, or left when there's no room), kept on screen.
  function place() {
    const a = props.target.anchor;
    let left = a.right + MARGIN;
    if (left + CARD_WIDTH > window.innerWidth - MARGIN) left = a.left - CARD_WIDTH - MARGIN;
    left = Math.max(MARGIN, left);
    const top = Math.max(MARGIN, Math.min(a.top, window.innerHeight - card.offsetHeight - MARGIN));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }
  onMount(() => {
    place();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeProfile();
    window.addEventListener("keydown", onKey);
    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener("keydown", onKey);
    });
  });

  async function saveNotes() {
    if (dirty()) await save.run(() => saveUserNote(userId, alias(), note()));
  }

  async function message() {
    const roomId = await dm.run(() => startDm(userId));
    if (roomId) {
      closeProfile();
      props.onOpenRoom(roomId);
    }
  }

  return (
    <div
      class="profile-backdrop"
      onClick={(e) => e.target === e.currentTarget && closeProfile()}
    >
      <div class="profile-card" ref={card} role="dialog" aria-label={`Profile of ${userId}`} style={{ width: `${CARD_WIDTH}px` }}>
        <div class="profile-banner" style={{ background: avatarColor(userId) }} />
        <Show
          when={profile()?.avatar}
          fallback={
            <span class="avatar profile-avatar" style={{ background: avatarColor(userId) }}>
              {initials(displayName())}
            </span>
          }
        >
          {(src) => <img class="avatar profile-avatar avatar-img" src={mediaUrl(src(), { thumb: 80 })} alt="" />}
        </Show>
        <div class="profile-body">
          <h3 class="profile-name">{alias().trim() || saved().alias || displayName()}</h3>
          <Show when={saved().alias}>
            <div class="profile-sub">{displayName()}</div>
          </Show>
          <div class="profile-mxid muted small" title="User ID">
            {userId}
          </div>
          <Show when={profile.error}>
            <p class="error small">{String(profile.error)}</p>
          </Show>

          <label class="profile-field">
            <span class="profile-label">Alias (only you see it)</span>
            <input
              value={alias()}
              placeholder={displayName()}
              maxLength={64}
              onInput={(e) => setAlias(e.currentTarget.value)}
              onBlur={saveNotes}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
          </label>
          <label class="profile-field">
            <span class="profile-label">Note</span>
            <textarea
              value={note()}
              placeholder="Click to add a note"
              rows={3}
              maxLength={1000}
              onInput={(e) => setNote(e.currentTarget.value)}
              onBlur={saveNotes}
            />
          </label>
          <Show when={save.error() || dm.error()}>
            <p class="error small">{save.error() || dm.error()}</p>
          </Show>

          <Show when={!isMe}>
            <button class="profile-message" onClick={message} disabled={dm.busy()}>
              {dm.busy() ? "Opening…" : "Message"}
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
