// What can be done about a person: message them, tag them, share their
// profile, and (with the right power level) change their role or remove them
// from the room. The same list shows on the profile card, in the right-click
// menu on a name and in the members panel. Anything that hurts somebody asks
// first, naming the person and the room; the backend checks again.
import { createSignal, Show, untrack } from "solid-js";
import {
  banUser,
  cancelInvitation,
  kickUser,
  removeRecentMessages,
  roomSettings,
  setUserIgnored,
  setUserRank,
  startDm,
  unbanUser,
  userPermissions,
  verifyUser,
  type UserPermissions,
} from "./lib/api";
import { copyAndSay, profileLink } from "./lib/share";
import { requestMention } from "./lib/mentions";
import { isUserMuted, muteUser } from "./lib/mute";
import { closeProfile, localpart, notes, openProfile } from "./lib/people";
import { menuPoint, openContextMenuAt, type MenuItem } from "./ContextMenu";
import {
  BanIcon,
  BellOffIcon,
  CheckIcon,
  CloseIcon,
  CopyAtIcon,
  CopyIcon,
  DoorIcon,
  EyeOffIcon,
  MessageIcon,
  PencilIcon,
  ShareIcon,
  ShieldIcon,
  TrashIcon,
  UserIcon,
  UsersIcon,
} from "./icons";
import { openMenuDialog } from "./rooms/MenuDialogs";
import { Modal, useAction } from "./ui";

type Config = { ownUserId: () => string; onOpenRoom: (roomId: string) => void };
let config: Config = { ownUserId: () => "", onOpenRoom: () => {} };

/** Chat tells us who we are and how to show a room. */
export function configureUserActions(c: Config) {
  config = c;
}

/** Who a room action is about, and what the menu needs to name them. */
export type Subject = {
  userId: string;
  roomId: string | null;
  name?: string;
  /** The room's name, when known: the confirmation asks the backend otherwise. */
  roomName?: string;
  /** Where to show the profile from "View profile". */
  anchor?: Element;
  /** The menu is the profile card's own: there is no "View profile" to offer. */
  onCard?: boolean;
};

/** What we know of our standing with someone: only the first four are needed. */
export type Standing = Pick<UserPermissions, "rank" | "can_kick" | "can_ban" | "assignable_ranks" | "ignored"> &
  Partial<UserPermissions>;

const nameOf = (s: Subject) => notes[s.userId]?.alias || s.name || localpart(s.userId);

// --- What the panel of members must reload for ------------------------------

const [changes, setChanges] = createSignal(0);
/** Goes up each time something changed who is in a room or what they are. */
export const memberChanges = changes;
const changed = () => setChanges((n) => n + 1);

// --- Asking first -------------------------------------------------------------

export type ModerationKind =
  | "kick"
  | "ban"
  | "unban"
  | "cancel-invitation"
  | "remove-messages"
  | "admin"
  | "mute"
  | "ignore"
  | "unignore";

type Moderation = { kind: ModerationKind; subject: Subject };
const [moderation, setModeration] = createSignal<Moderation | null>(null);

/** Ask before doing it: the window names the person and the room. */
export const askModeration = (kind: ModerationKind, subject: Subject) => setModeration({ kind, subject });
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

const RANK_NAMES: Record<number, string> = { 100: "Admin", 50: "Moderator", 0: "Member", [-1]: "Can't write" };

/** Groups of entries, one separator between those that have any. */
function groups(...lists: MenuItem[][]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const list of lists.filter((l) => l.length > 0)) {
    if (out.length > 0) out.push("separator");
    out.push(...list);
  }
  return out;
}

/** The actions of one person, as menu entries. `perms` is null when unknown. */
export function userMenuItems(subject: Subject, perms: Standing | null, after: () => void = () => {}): MenuItem[] {
  const { userId, roomId } = subject;
  const isMe = userId === config.ownUserId();
  const done = () => {
    closeProfile();
    after();
  };

  const reach: MenuItem[] = [];
  if (!subject.onCard) {
    reach.push({
      label: "View profile",
      icon: () => <UserIcon size={18} />,
      onClick: () => {
        after();
        openProfile(userId, subject.anchor ?? document.body, roomId);
      },
    });
  }
  if (!isMe) {
    reach.push({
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
  if (roomId && !isMe) {
    reach.push({
      label: "Mention",
      icon: () => <CopyAtIcon size={18} />,
      onClick: () => {
        requestMention({ userId, label: nameOf(subject), realName: subject.name || localpart(userId) });
        done();
      },
    });
  }

  const about: MenuItem[] = [];
  if (!isMe) {
    about.push({
      label: "Edit alias",
      icon: () => <PencilIcon size={18} />,
      onClick: () => {
        done();
        openMenuDialog({ kind: "alias", userId, name: subject.name || localpart(userId) });
      },
    });
  }
  about.push(
    {
      label: "Copy user ID",
      icon: () => <CopyIcon size={18} />,
      failed: "Could not copy the user ID",
      onClick: () => {
        after();
        return copyAndSay(userId, "User ID copied");
      },
    },
    {
      label: "Share profile",
      failed: "Could not copy the link",
      icon: () => <ShareIcon size={18} />,
      onClick: () => {
        after();
        return copyAndSay(profileLink(userId), "Profile link copied");
      },
    },
  );
  if (!isMe) {
    about.push({
      label: "Verify",
      icon: () => <ShieldIcon size={18} />,
      onClick: () => {
        done();
        void askToVerify(userId);
      },
    });
  }

  const role: MenuItem[] = [];
  const ranks = perms?.assignable_ranks ?? [];
  if (roomId && ranks.length > 0) {
    role.push({
      label: "Role",
      icon: () => <UsersIcon size={18} />,
      items: [...ranks]
        .sort((a, b) => b - a)
        .map((rank) => ({
          label: RANK_NAMES[rank] ?? `Rank ${rank}`,
          checked: perms?.rank === rank,
          failed: "Could not change the role",
          onClick: () => {
            if (perms?.rank === rank) return;
            // Nobody can take an admin's rank back from them.
            if (rank === 100) return askModeration("admin", subject);
            done();
            return setUserRank(roomId, userId, rank).then(changed);
          },
        })),
    });
  }

  const silence: MenuItem[] = [];
  // Power level -1: the person stays in the room but can't write in it.
  if (roomId && ranks.includes(-1)) {
    const silenced = perms?.rank === -1;
    silence.push({
      label: silenced ? "Let them write again" : "Stop them writing here",
      icon: () => <EyeOffIcon size={18} />,
      danger: !silenced,
      failed: "Could not change the role",
      onClick: () => {
        if (!silenced) return askModeration("mute", subject);
        done();
        return setUserRank(roomId, userId, 0).then(changed);
      },
    });
  }
  if (!isMe) {
    const silenced = isUserMuted(userId);
    silence.push({
      label: silenced ? "Stop silencing" : "Silence their notifications",
      icon: () => <BellOffIcon size={18} />,
      danger: !silenced,
      failed: "Could not change the notifications",
      onClick: () => {
        after();
        return muteUser(userId, !silenced);
      },
    });
  }

  const risky: MenuItem[] = [];
  const standing = perms?.membership ?? null;
  if (roomId && perms?.can_remove_messages) {
    risky.push({
      label: "Remove recent messages",
      icon: () => <TrashIcon size={18} />,
      danger: true,
      onClick: () => askModeration("remove-messages", subject),
    });
  }
  if (roomId && perms?.can_kick && standing === "joined") {
    risky.push({
      label: "Remove from room",
      icon: () => <DoorIcon size={18} />,
      danger: true,
      onClick: () => askModeration("kick", subject),
    });
  }
  if (roomId && perms?.can_kick && standing === "invited") {
    risky.push({
      label: "Cancel invitation",
      icon: () => <CloseIcon size={18} />,
      danger: true,
      onClick: () => askModeration("cancel-invitation", subject),
    });
  }
  if (roomId && standing === "banned") {
    if (perms?.can_unban) {
      risky.push({
        label: "Unban",
        icon: () => <CheckIcon size={18} />,
        onClick: () => askModeration("unban", subject),
      });
    }
  } else if (roomId && perms?.can_ban) {
    risky.push({
      label: "Ban",
      icon: () => <BanIcon size={18} />,
      danger: true,
      onClick: () => askModeration("ban", subject),
    });
  }
  if (!isMe) {
    risky.push({
      label: perms?.ignored ? "Stop ignoring" : "Ignore",
      icon: () => <BanIcon size={18} />,
      danger: !perms?.ignored,
      onClick: () => askModeration(perms?.ignored ? "unignore" : "ignore", subject),
    });
  }
  return groups(reach, about, role, silence, risky);
}

/** Right-click on a name or avatar. */
export function openUserMenu(e: MouseEvent, subject: Subject) {
  e.preventDefault();
  const { x, y, keyboard } = menuPoint(e);
  const anchor = subject.anchor ?? (e.currentTarget instanceof Element ? e.currentTarget : undefined);
  const named = { ...subject, anchor };
  const perms = subject.roomId
    ? userPermissions(subject.roomId, subject.userId).catch(() => null)
    : Promise.resolve(null);
  perms.then((p) => openContextMenuAt(x, y, userMenuItems(named, p), { keyboard }));
}

type Words = { title: string; verb: string; busy: string; danger: boolean; reason?: boolean };

const COPY: Record<ModerationKind, Words> = {
  kick: { title: "Remove from room", verb: "Remove", busy: "Removing…", danger: true, reason: true },
  ban: { title: "Ban from room", verb: "Ban", busy: "Banning…", danger: true, reason: true },
  unban: { title: "Unban", verb: "Unban", busy: "Unbanning…", danger: false },
  "cancel-invitation": {
    title: "Cancel invitation",
    verb: "Cancel invitation",
    busy: "Cancelling…",
    danger: true,
  },
  "remove-messages": {
    title: "Remove recent messages",
    verb: "Remove messages",
    busy: "Removing…",
    danger: true,
  },
  admin: { title: "Make admin", verb: "Make admin", busy: "Working…", danger: true },
  mute: { title: "Stop them writing", verb: "Stop them writing", busy: "Working…", danger: true },
  ignore: { title: "Ignore user", verb: "Ignore", busy: "Ignoring…", danger: true },
  unignore: { title: "Stop ignoring user", verb: "Stop ignoring", busy: "Working…", danger: false },
};

/** Most messages one go removes: the backend never takes more. */
const MOST_MESSAGES = 100;

/** Mount once (in Chat): the confirmations of what hurts someone, and why a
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
  const [count, setCount] = createSignal(20);
  const [outcome, setOutcome] = createSignal<{ removed: number; failed: number } | null>(null);
  const { busy, error, run } = useAction();
  const name = untrack(() => nameOf(m.subject));
  // The room's name is asked for when nobody gave it: the button waits for it,
  // so that nobody confirms something about a room they were not told.
  const [room, setRoom] = createSignal(m.subject.roomName ?? "");
  const needsName = !!m.subject.roomId && !m.subject.roomName;
  const [named, setNamed] = createSignal(!needsName);
  if (needsName) {
    roomSettings(m.subject.roomId!)
      .then((s) => setRoom(s.name.trim()))
      .catch(() => undefined)
      .finally(() => setNamed(true));
  }
  const where = () => (room() ? room() : "this room");
  const who = () => <strong>{name}</strong>;
  const detail = () =>
    ({
      kick: <>{who()} will be removed from <strong>{where()}</strong>. They can join again.</>,
      ban: <>{who()} will be removed from <strong>{where()}</strong> and cannot join again until unbanned.</>,
      unban: <>{who()} will be able to join <strong>{where()}</strong> again.</>,
      "cancel-invitation": <>The invitation of {who()} to <strong>{where()}</strong> will be cancelled.</>,
      "remove-messages": (
        <>
          The latest messages {who()} sent in <strong>{where()}</strong> will be removed for everyone, among the
          messages loaded here. This can't be undone.
        </>
      ),
      admin: (
        <>
          {who()} will be an admin of <strong>{where()}</strong> and able to change everything there. You won't be
          able to take this back.
        </>
      ),
      mute: <>{who()} will stay in <strong>{where()}</strong> but won't be able to write there.</>,
      ignore: <>Everything {who()} sends will be hidden from you, in every room.</>,
      unignore: <>You will see what {who()} sends again.</>,
    })[m.kind];

  async function go() {
    const { userId, roomId } = m.subject;
    const result = await run(async () => {
      switch (m.kind) {
        case "kick":
          await kickUser(roomId!, userId, reason());
          break;
        case "ban":
          await banUser(roomId!, userId, reason());
          break;
        case "unban":
          await unbanUser(roomId!, userId);
          break;
        case "cancel-invitation":
          await cancelInvitation(roomId!, userId);
          break;
        case "admin":
          await setUserRank(roomId!, userId, 100);
          break;
        case "mute":
          await setUserRank(roomId!, userId, -1);
          break;
        case "remove-messages":
          return removeRecentMessages(roomId!, userId, count());
        default:
          await setUserIgnored(userId, m.kind === "ignore");
      }
      return true as const;
    });
    if (result === undefined) return;
    if (m.kind !== "ignore" && m.kind !== "unignore") changed();
    if (typeof result === "object") {
      setOutcome(result);
      return;
    }
    setModeration(null);
    closeProfile();
  }

  const finish = () => {
    setModeration(null);
    closeProfile();
  };
  const report = () => {
    const o = outcome()!;
    if (o.removed === 0 && o.failed === 0) return `${name} has no messages loaded in ${where()} to remove.`;
    const removed = `${o.removed} message${o.removed === 1 ? "" : "s"} removed.`;
    return o.failed > 0 ? `${removed} ${o.failed} could not be removed.` : removed;
  };

  return (
    <Modal title={copy.title} onClose={() => setModeration(null)}>
      <Show
        when={outcome()}
        fallback={
          <>
            <p class="muted">{detail()}</p>
            <Show when={copy.reason}>
              <label class="profile-field">
                <span class="profile-label">Reason (optional, they see it)</span>
                <input value={reason()} maxlength={200} onInput={(e) => setReason(e.currentTarget.value)} />
              </label>
            </Show>
            <Show when={m.kind === "remove-messages"}>
              <label class="profile-field">
                <span class="profile-label">How many of their latest messages (up to {MOST_MESSAGES})</span>
                <input
                  type="number"
                  min={1}
                  max={MOST_MESSAGES}
                  value={count()}
                  onInput={(e) => setCount(Math.max(1, Math.min(MOST_MESSAGES, Math.floor(e.currentTarget.valueAsNumber) || 1)))}
                />
              </label>
            </Show>
            <Show when={error()}>
              <p class="error small">{error()}</p>
            </Show>
            <div class="modal-actions">
              <button class="link" onClick={() => setModeration(null)} disabled={busy()}>
                Cancel
              </button>
              <button class={copy.danger ? "danger" : ""} onClick={go} disabled={busy() || !named()}>
                {busy() ? copy.busy : copy.verb}
              </button>
            </div>
          </>
        }
      >
        <p>{report()}</p>
        <div class="modal-actions">
          <button onClick={finish}>Close</button>
        </div>
      </Show>
    </Modal>
  );
}
