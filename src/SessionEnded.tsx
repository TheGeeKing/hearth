import { createSignal } from "solid-js";
import { Modal } from "./ui";

/** Tells the user that the server ended their session, over whatever is on screen. */
export default function SessionEnded(props: {
  userId: string;
  onSignOut: () => Promise<void>;
  onLater: () => void;
}) {
  const [busy, setBusy] = createSignal(false);

  async function signOut() {
    setBusy(true);
    await props.onSignOut();
  }

  return (
    <Modal title="Your session has ended">
      <p>
        The server no longer accepts the sign-in of <strong>{props.userId}</strong> on this device. New
        messages won't arrive until you sign in again.
      </p>
      <p class="muted">
        Signing in again first deletes this account's data on this device, including encryption keys, drafts and
        unsent messages. Have your recovery key or another verified device ready, or you may lose access
        to old encrypted messages.
      </p>
      <div class="modal-actions">
        <button class="link" onClick={() => props.onLater()} disabled={busy()} autofocus>
          Not now
        </button>
        <button class="danger" onClick={signOut} disabled={busy()}>
          {busy() ? "One moment…" : "Sign in again"}
        </button>
      </div>
    </Modal>
  );
}
