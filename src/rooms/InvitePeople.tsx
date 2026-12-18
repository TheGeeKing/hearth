import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  inviteCandidates,
  inviteUsers,
  roomLink,
  type FoundPerson,
  type InviteCandidate,
  type RoomSummary,
} from "../lib/api";
import { onSettledAsync } from "../lib/lifecycle";
import { roomName, userName } from "../lib/people";
import { copyAndSay } from "../lib/share";
import { showError, showToast } from "../lib/toast";
import { LinkIcon } from "../icons";
import PeoplePicker, { createPickedPeople, type PickedPeople } from "../PeoplePicker";
import { Modal, useAction } from "../ui";

type Failure = { person: FoundPerson; error: string };

const nameOf = (p: FoundPerson) => userName(p.user_id, p.display_name);

/** "Maya", "Maya and Sam", or "5 people". */
const listNames = (people: FoundPerson[]) =>
  people.length > 2 ? `${people.length} people` : people.map(nameOf).join(" and ");

/**
 * Inviting those chosen in a picker. Those who could not be invited stay
 * chosen, with the reason in `failed`, to try again.
 */
export function createInviting(picked: PickedPeople) {
  const [invited, setInvited] = createSignal<string[]>([]);
  const [failed, setFailed] = createSignal<Failure[]>([]);
  let closed = false;
  onCleanup(() => {
    closed = true;
  });

  /** Whether everybody was invited. Rejects when the reason isn't about one of them. */
  async function send(roomId: string): Promise<boolean> {
    const people = picked.all();
    const problems: Failure[] = [];
    const done: FoundPerson[] = [];
    try {
      const results = await inviteUsers(roomId, people.map((p) => p.user_id));
      people.forEach((person, i) => {
        const error = results[i].error;
        if (error) problems.push({ person, error });
        else done.push(person);
      });
    } catch (e) {
      if (closed) showError(`Could not invite ${listNames(people)}`, e);
      throw e;
    }
    if (done.length > 0) showToast(`Invited ${listNames(done)}`);
    if (!closed) {
      setFailed(problems);
      setInvited((ids) => [...ids, ...done.map((p) => p.user_id)]);
      picked.setPeople(problems.map((f) => f.person));
      picked.setText("");
    } else if (problems.length > 0) {
      // The window that lists them is gone.
      showError(`Could not invite ${listNames(problems.map((f) => f.person))}`, problems[0].error);
    }
    return problems.length === 0;
  }

  return {
    send,
    isInvited: (userId: string) => invited().includes(userId),
    /** Of those still chosen, who could not be invited the last time. */
    failed: () => failed().filter((f) => picked.isPicked(f.person.user_id)),
    /** Its window was closed, maybe while sending. */
    closed: () => closed,
  };
}

export function InviteProblems(props: { failed: Failure[] }) {
  return (
    <Show when={props.failed.length > 0}>
      <div class="invite-problems small" role="alert">
        <p>{props.failed.length === 1 ? "One person" : `${props.failed.length} people`} could not be invited:</p>
        <ul>
          <For each={props.failed}>
            {(f) => (
              <li>
                <strong>{nameOf(f.person)}</strong>: <span class="error">{f.error}</span>
              </li>
            )}
          </For>
        </ul>
      </div>
    </Show>
  );
}

/** Invite people to a room or a space. */
export function InviteUserDialog(props: {
  room: RoomSummary;
  /** All our rooms, for the people we talk with. */
  rooms: readonly RoomSummary[];
  ownUserId: string;
  onClose: () => void;
}) {
  const [there, setThere] = createSignal<InviteCandidate[]>([]);
  const [unchecked, setUnchecked] = createSignal(false);
  const membership = createMemo(() => new Map(there().map((c) => [c.user_id, c.membership])));
  const kind = () => (props.room.is_space ? "space" : "room");

  const picked: PickedPeople = createPickedPeople({
    ownUserId: () => props.ownUserId,
    unavailable: (id) => {
      const now = inviting.isInvited(id) ? "invited" : membership().get(id);
      if (now === "joined") return `Already in this ${kind()}`;
      if (now === "banned") return `Banned from this ${kind()}`;
      return now && "Already invited";
    },
  });
  const inviting = createInviting(picked);
  const { busy, error, run } = useAction();

  onSettledAsync(async (_, gone) => {
    try {
      const people = await inviteCandidates(props.room.room_id);
      if (!gone()) setThere(people);
    } catch (e) {
      console.warn("could not load who is in the room", e);
      if (!gone()) setUnchecked(true);
    }
  });

  const count = () => picked.all().length;
  const retrying = () => count() > 0 && inviting.failed().length === count();

  async function submit() {
    if (busy() || count() === 0) return;
    const roomId = props.room.room_id;
    const everybody = await run(() => inviting.send(roomId));
    // Closed meanwhile, `onClose` would close whatever took its place.
    if (everybody && !inviting.closed()) props.onClose();
  }

  const copyLink = () =>
    roomLink(props.room.room_id)
      .then((link) => copyAndSay(link, "Link copied"))
      .catch((e) => showError("Could not copy the link", e));

  return (
    <Modal title={`Invite to ${roomName(props.room)}`} onClose={props.onClose}>
      <form
        class="stack people-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <PeoplePicker picked={picked} rooms={props.rooms} busy={busy()} onSubmit={submit} />
        <Show when={unchecked()}>
          <p class="small muted">Couldn't check who is already in this {kind()}.</p>
        </Show>
        <InviteProblems failed={inviting.failed()} />
        <Show when={error()}>
          <p class="error small" role="alert">
            {error()}
          </p>
        </Show>
        <div class="modal-actions">
          <button
            type="button"
            class="link copy-link"
            title={`A link to this ${kind()}. If it is private, people still need an invitation.`}
            onClick={copyLink}
          >
            <LinkIcon size={16} /> Copy invite link
          </button>
          <button type="button" class="link" onClick={() => props.onClose()}>
            Done
          </button>
          <button type="submit" disabled={busy() || count() === 0}>
            {busy() ? "Inviting…" : retrying() ? "Try again" : count() > 1 ? `Invite ${count()} people` : "Invite"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
