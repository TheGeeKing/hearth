import { createSignal, Show } from "solid-js";
import { createRoom, startDm, type RoomSummary } from "../lib/api";
import PeoplePicker, { createPickedPeople, type PickedPeople } from "../PeoplePicker";
import { takeText } from "../lib/prefill";
import { Modal, useAction } from "../ui";
import { createInviting, InviteProblems } from "./InvitePeople";

/**
 * Chat with someone, in the conversation we have with them if there is one.
 * Several people get a new private room together.
 */
export function StartChatDialog(props: {
  /** All our rooms, for the people we talk with. */
  rooms: readonly RoomSummary[];
  ownUserId: string;
  onClose: () => void;
  onOpened: (roomId: string) => void;
}) {
  const [name, setName] = createSignal("");
  /** The group, once made: trying the invitations again must not make another. */
  const [group, setGroup] = createSignal<string | null>(null);
  const picked: PickedPeople = createPickedPeople({
    ownUserId: () => props.ownUserId,
    // The quick switcher may have been asked to find somebody.
    initialText: takeText("people"),
    unavailable: (id) => (inviting.isInvited(id) ? "Already invited" : undefined),
  });
  const inviting = createInviting(picked);
  const { busy, error, run } = useAction();

  const count = () => picked.all().length;
  const isNewGroup = () => !group() && count() > 1;
  const action = () => {
    if (group()) return busy() ? "Inviting…" : inviting.failed().length === count() ? "Try again" : "Invite";
    if (isNewGroup()) return busy() ? "Creating…" : "Create group";
    return busy() ? "Starting…" : "Start chat";
  };

  async function submit() {
    const people = picked.all();
    if (busy() || people.length === 0) return;
    const roomId = await run(async () => {
      let id = group();
      if (!id && people.length === 1) return startDm(people[0].user_id);
      if (!id) {
        id = (await createRoom({ name: name().trim(), topic: null, public: false, encrypted: true })).room_id;
        setGroup(id);
      }
      return (await inviting.send(id)) ? id : undefined;
    });
    // Closed meanwhile: they stay where they are now.
    if (roomId && !inviting.closed()) props.onOpened(roomId);
  }

  return (
    <Modal title="Start a chat" onClose={props.onClose}>
      <form
        class="stack people-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <PeoplePicker picked={picked} rooms={props.rooms} busy={busy()} onSubmit={submit} />
        <Show when={isNewGroup()}>
          <input
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="Group name (optional)"
            aria-label="Group name (optional)"
            readonly={busy()}
          />
        </Show>
        <InviteProblems failed={inviting.failed()} />
        <Show when={error()}>
          <p class="error small" role="alert">
            {error()}
          </p>
        </Show>
        <p class="small muted">
          {group()
            ? "The group is made, but not everybody is invited yet."
            : isNewGroup()
              ? "This makes a private group, end-to-end encrypted."
              : "Chats are end-to-end encrypted."}
        </p>
        <div class="modal-actions">
          <Show
            when={group()}
            fallback={
              <button type="button" class="link" onClick={() => props.onClose()}>
                Cancel
              </button>
            }
          >
            {(id) => (
              <button type="button" class="link" disabled={busy()} onClick={() => props.onOpened(id())}>
                Open the group
              </button>
            )}
          </Show>
          <button type="submit" disabled={busy() || count() === 0}>
            {action()}
          </button>
        </div>
      </form>
    </Modal>
  );
}
