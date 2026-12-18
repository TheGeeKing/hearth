// The small windows only the room menu opens: naming someone, and declining an
// invitation for good.
import { createMemo, createSignal, Loading, Show, untrack } from "solid-js";
import { declineInvite, inviteDetails, setUserIgnored } from "../lib/api";
import { aliasOf, notes, saveUserNote } from "../lib/people";
import { Modal, useAction } from "../ui";

type MenuDialog =
  | { kind: "alias"; userId: string; name: string }
  | { kind: "decline-ignore"; roomId: string; name: string };

const [opened, setOpened] = createSignal<MenuDialog | null>(null);

export const openMenuDialog = (dialog: MenuDialog) => setOpened({ ...dialog });
export const closeMenuDialog = () => setOpened(null);

/** Mount once (in Chat): draws the window opened by `openMenuDialog`. */
export default function MenuDialogs(props: { onDeclined: (roomId: string) => void }) {
  return (
    <Show when={opened()} keyed>
      {(dialog) =>
        dialog.kind === "alias" ? (
          <AliasDialog userId={dialog.userId} name={dialog.name} />
        ) : (
          <DeclineAndIgnoreDialog
            roomId={dialog.roomId}
            name={dialog.name}
            onDeclined={() => props.onDeclined(dialog.roomId)}
          />
        )
      }
    </Show>
  );
}

function AliasDialog(props: { userId: string; name: string }) {
  const [alias, setAlias] = createSignal(untrack(() => aliasOf(props.userId) ?? ""));
  const { busy, error, run } = useAction();

  async function save() {
    const note = notes[props.userId]?.note ?? "";
    const done = await run(async () => {
      await saveUserNote(props.userId, alias().trim(), note);
      return true;
    });
    if (done) closeMenuDialog();
  }

  return (
    <Modal title="Edit alias" onClose={closeMenuDialog}>
      <p class="muted">
        Your own name for {props.name}. Only you see it. Leave it empty to use the name they chose.
      </p>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          aria-label="Alias"
          value={alias()}
          placeholder={props.name}
          maxlength={64}
          autocomplete="off"
          autofocus
          disabled={busy()}
          onInput={(e) => setAlias(e.currentTarget.value)}
        />
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <div class="modal-actions">
          <button type="button" class="link" onClick={closeMenuDialog}>
            Cancel
          </button>
          <button type="submit" disabled={busy()}>
            {busy() ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeclineAndIgnoreDialog(props: { roomId: string; name: string; onDeclined: () => void }) {
  const info = createMemo(() =>
    inviteDetails(props.roomId).then(
      (invite) => ({ ...invite, failed: "" }),
      (e) => ({ inviter_id: null, inviter_name: null, failed: String(e) }),
    ),
  );
  const { busy, error, run } = useAction();
  /** Declined already: a retry only has the second half to do. */
  let declined = false;
  const sender = () => {
    const { inviter_id: id, inviter_name: name } = info();
    return (id && aliasOf(id)) || name || id || "The sender";
  };

  async function go(userId: string) {
    const done = await run(async () => {
      if (!declined) await declineInvite(props.roomId);
      declined = true;
      await setUserIgnored(userId, true);
      return true;
    });
    if (declined) props.onDeclined();
    if (done) closeMenuDialog();
  }

  return (
    <Modal title="Decline and ignore?" onClose={closeMenuDialog}>
      <Loading fallback={<p class="muted">Loading invite…</p>}>
        <Show
          when={info().inviter_id}
          fallback={
            <p class="error small">
              Could not find who sent it{info().failed && `: ${info().failed}`}. You can still decline the invitation.
            </p>
          }
        >
          <p class="muted">
            The invitation to {props.name} will be declined. Everything <strong>{sender()}</strong>
            <Show when={info().inviter_id !== sender()}> ({info().inviter_id})</Show> sends will be hidden from you, in
            every room.
          </p>
        </Show>
      </Loading>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
      <div class="modal-actions">
        <button class="link" onClick={closeMenuDialog} disabled={busy()}>
          Cancel
        </button>
        <Loading fallback={<button class="danger" disabled>Decline and ignore</button>}>
          <button
            class="danger"
            disabled={busy() || !info().inviter_id}
            onClick={() => void go(info().inviter_id!)}
          >
            {busy() ? "Declining…" : "Decline and ignore"}
          </button>
        </Loading>
      </div>
    </Modal>
  );
}
