// What can be done about a person: message them, tag them, share their
// profile, and (with the right power level) remove them from the room. The
// same list shows on the profile card and in the right-click menu on a name.
import { createSignal, Show, untrack } from "solid-js";
import { banUser, kickUser, setUserIgnored, setUserRank, startDm, userPermissions, verifyUser, type UserPermissions } from "./lib/api";
import { copyAndSay, profileLink } from "./lib/share";
import { requestMention } from "./lib/mentions";
import { isUserMuted, muteUser } from "./lib/mute";
import { closeProfile, localpart, notes } from "./lib/people";
import { menuPoint, openContextMenuAt, type MenuItem } from "./ContextMenu";
import { BanIcon, BellOffIcon, CopyAtIcon, DoorIcon, EyeOffIcon, MessageIcon, ShareIcon, ShieldIcon } from "./icons";
import { Modal, useAction } from "./ui";

type Config = { ownUserId: () => string; onOpenRoom: (roomId: string) => void };
let config: Config = { ownUserId: () => "", onOpenRoom: () => {} };

/** Chat tells us who we are and how to show a room. */
export function configureUserActions(c: Config) {
  config = c;
}

/** Who a room action is about, and what the menu needs to name them. */
export type Subject = { userId: string; roomId: string | null; name?: string };

const nameOf = (s: Subject) => notes[s.userId]?.alias || s.name || localpart(s.userId);

// --- Kick, ban and ignore ask first -----------------------------------------

type Moderation = { kind: "kick" | "ban" | "ignore" | "unignore"; subject: Subject };
const [moderation, setModeration] = createSignal<Moderation | null>(null);

export const closeModeration = () => setModeration(null);

// --- Verification ------------------------------------------------------------

const [verifyError, setVerifyError] = createSignal<string | null>(null);
let asking = false;

/** The verification dialog opens by itself once the request is sent. */
async function askToVerify(userId: string) {
  // Sending can take a while (it may create a room): don't send a second one.
  if (asking) return;
  asking = true;
  try {
    await verifyUser(userId);
  } catch (e) {
    setVerifyError(String(e));
  } finally {
    asking = false;
  }
}

/** The actions of one person, as menu entries. `perms` is null when unknown. */
export function userMenuItems(
  subject: Subject,
  perms: UserPermissions | null,
  after: () => void = () => {},
): MenuItem[] {
  const { userId, roomId } = subject;
  const isMe = userId === config.ownUserId();
  const items: MenuItem[] = [];
  if (!isMe) {
    items.push({
      label: "Send message",
      icon: () => <MessageIcon size={18} />,
      failed: "Could not open the conversation",
      onClick: async () => {
        after();
        const dm = await startDm(userId);
        closeProfile();
        config.onOpenRoom(dm);
      },
    });
  }
  if (!isMe) {
    items.push({
      label: "Verify",
      icon: () => <ShieldIcon size={18} />,
      onClick: () => {
        closeProfile();
        after();
        askToVerify(userId);
      },
    });
  }
  items.push({
    label: "Share profile",
    failed: "Could not copy the link",
    icon: () => <ShareIcon size={18} />,
    onClick: () => {
      after();
      return copyAndSay(profileLink(userId), "Profile link copied");
    },
  });
  if (roomId && !isMe) {
    items.push({
      label: "Mention",
      icon: () => <CopyAtIcon size={18} />,
      onClick: () => {
        requestMention({ userId, label: nameOf(subject), realName: subject.name || localpart(userId) });
        closeProfile();
        after();
      },
    });
  }
  const risky: MenuItem[] = [];
  // Power level -1: the person stays in the room but can't write in it.
  if (roomId && perms?.assignable_ranks.includes(-1)) {
    const silenced = perms.rank === -1;
    risky.push({
      label: silenced ? "Unmute in room" : "Mute in room",
      icon: () => <EyeOffIcon size={18} />,
      danger: !silenced,
      failed: "Could not change the rank",
      onClick: () => {
        closeProfile();
        after();
        return setUserRank(roomId, userId, silenced ? 0 : -1);
      },
    });
  }
  if (!isMe) {
    risky.push({
      label: isUserMuted(userId) ? "Unmute notifications" : "Mute notifications",
      icon: () => <BellOffIcon size={18} />,
      danger: !isUserMuted(userId),
      failed: "Could not change the notifications",
      onClick: () => {
        after();
        return muteUser(userId, !isUserMuted(userId));
      },
    });
  }
  if (roomId && perms?.can_kick) {
    risky.push({
      label: "Kick from room",
      icon: () => <DoorIcon size={18} />,
      danger: true,
      onClick: () => setModeration({ kind: "kick", subject }),
    });
  }
  if (roomId && perms?.can_ban) {
    risky.push({
      label: "Ban from room",
      icon: () => <BanIcon size={18} />,
      danger: true,
      onClick: () => setModeration({ kind: "ban", subject }),
    });
  }
  if (!isMe) {
    risky.push({
      label: perms?.ignored ? "Stop ignoring" : "Ignore",
      icon: () => <BanIcon size={18} />,
      danger: !perms?.ignored,
      onClick: () => setModeration({ kind: perms?.ignored ? "unignore" : "ignore", subject }),
    });
  }
  return risky.length > 0 ? [...items, "separator", ...risky] : items;
}

/** Right-click on a name or avatar. */
export function openUserMenu(e: MouseEvent, subject: Subject) {
  e.preventDefault();
  const { x, y, keyboard } = menuPoint(e);
  const perms = subject.roomId
    ? userPermissions(subject.roomId, subject.userId).catch(() => null)
    : Promise.resolve(null);
  perms.then((p) => openContextMenuAt(x, y, userMenuItems(subject, p), { keyboard }));
}

const COPY = {
  kick: { title: "Kick from room", verb: "Kick", busy: "Kicking…", reason: true },
  ban: { title: "Ban from room", verb: "Ban", busy: "Banning…", reason: true },
  ignore: { title: "Ignore user", verb: "Ignore", busy: "Ignoring…", reason: false },
  unignore: { title: "Stop ignoring user", verb: "Stop ignoring", busy: "Working…", reason: false },
};

/** Mount once (in Chat): the confirmation of kick, ban and ignore, and why a
 * verification could not be asked for. */
export function ModerationDialog() {
  return (
    <>
      <Show when={moderation()} keyed>{(m) => <Confirm moderation={m} />}</Show>
      <Show when={verifyError()}>
        {(message) => (
          <Modal title="Could not verify" onClose={() => setVerifyError(null)}>
            <p class="error small">{message()}</p>
            <div class="modal-actions">
              <button onClick={() => setVerifyError(null)}>Close</button>
            </div>
          </Modal>
        )}
      </Show>
    </>
  );
}

function Confirm(props: { moderation: Moderation }) {
  const m = props.moderation;
  const copy = COPY[m.kind];
  const [reason, setReason] = createSignal("");
  const { busy, error, run } = useAction();
  const name = untrack(() => nameOf(m.subject));
  const detail = {
    kick: `${name} will be removed from the room. They can join again.`,
    ban: `${name} will be removed from the room and cannot join again until unbanned.`,
    ignore: `Everything ${name} sends will be hidden from you, in every room.`,
    unignore: `You will see what ${name} sends again.`,
  }[m.kind];

  async function go() {
    const { userId, roomId } = m.subject;
    const done = await run(async () => {
      if (m.kind === "kick") await kickUser(roomId!, userId, reason());
      else if (m.kind === "ban") await banUser(roomId!, userId, reason());
      else await setUserIgnored(userId, m.kind === "ignore");
      return true;
    });
    if (done) {
      setModeration(null);
      closeProfile();
    }
  }

  return (
    <Modal title={copy.title} onClose={() => setModeration(null)}>
      <p class="muted">{detail}</p>
      <Show when={copy.reason}>
        <label class="profile-field">
          <span class="profile-label">Reason (optional, they see it)</span>
          <input value={reason()} maxlength={200} onInput={(e) => setReason(e.currentTarget.value)} />
        </label>
      </Show>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={() => setModeration(null)} disabled={busy()}>
          Cancel
        </button>
        <button class={m.kind === "unignore" ? "" : "danger"} onClick={go} disabled={busy()}>
          {busy() ? copy.busy : copy.verb}
        </button>
      </div>
    </Modal>
  );
}
