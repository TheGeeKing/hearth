import { createSignal, Match, onSettled, Show, Switch } from "solid-js";
import {
  checkHomeserver,
  signInAgainOAuth,
  signInAgainPassword,
  type HomeserverInfo,
  type UserInfo,
} from "./lib/api";
import { Modal, useAction } from "./ui";

/** Failed sign-ins before the pop-up asks what to do. Nothing is ever deleted on its own. */
export const MAX_ATTEMPTS = 5;

/**
 * Tells the user that the server ended their session, over whatever is on screen.
 * Signing in again keeps this device's data; deleting it is a choice of its own.
 */
export default function SessionEnded(props: {
  user: UserInfo;
  /** With null when another account is on screen by then. */
  onSignedIn: (user: UserInfo | null) => void;
  /** Sign out, which deletes this account's data on this device. */
  onDelete: () => Promise<void>;
  onLater: () => void;
}) {
  const server = useAction();
  const { busy, error, setError, run } = useAction();
  const [info, setInfo] = createSignal<HomeserverInfo | null>(null);
  const [usePassword, setUsePassword] = createSignal(false);
  const [password, setPassword] = createSignal("");
  const [failed, setFailed] = createSignal(0);
  const [deleting, setDeleting] = createSignal(false);

  const left = () => MAX_ATTEMPTS - failed();
  const hasPassword = () => info()?.login_flows.includes("password") ?? false;

  async function findServer() {
    const found = await server.run(() => checkHomeserver(props.user.homeserver));
    if (!found) return;
    setUsePassword(!found.supports_oauth);
    setInfo(found);
  }
  onSettled(() => void findServer());

  async function signIn(task: () => Promise<UserInfo | null>) {
    // Taken now: the pop-up may be gone by the time the sign-in ends.
    const { onSignedIn } = props;
    const user = await run(task);
    setPassword("");
    if (user !== undefined) onSignedIn(user);
    else setFailed((n) => n + 1);
  }

  function tryAgain() {
    setError("");
    setFailed(0);
  }

  return (
    <Modal title={deleting() ? "Delete this account's data?" : "Your session has ended"}>
      <Switch>
        <Match when={deleting()}>
          <p>
            This signs <strong>{props.user.user_id}</strong> out and deletes from this device:
          </p>
          <ul>
            <li>encryption keys</li>
            <li>messages that were not sent, and drafts</li>
            <li>downloaded history, images and the search index</li>
            <li>favourite GIFs and muted rooms and people</li>
          </ul>
          <p class="muted">
            This can't be undone. Without your recovery key or another verified device, you may lose
            access to old encrypted messages.
          </p>
          <div class="modal-actions">
            <button class="link" onClick={() => setDeleting(false)} disabled={busy()}>
              Back
            </button>
            <button class="danger" onClick={() => run(props.onDelete)} disabled={busy()}>
              {busy() ? "Deleting…" : "Delete and sign out"}
            </button>
          </div>
        </Match>
        <Match when={!deleting()}>
          <p>
            The server no longer accepts the sign-in of <strong>{props.user.user_id}</strong> on this
            device, so new messages won't arrive. Sign in again to continue: your messages, keys and
            drafts stay on this device.
          </p>
          <Show when={error()}>
            <p class="error small" role="alert">
              {error()}
              <Show when={left() > 0}>
                {" "}
                {left() === 1 ? "1 attempt left." : `${left()} attempts left.`}
              </Show>
            </p>
          </Show>
          <Switch>
            <Match when={left() <= 0}>
              <p>
                That was {MAX_ATTEMPTS} failed attempts. You can try again, or delete this account's data
                from this device.
              </p>
              <button onClick={tryAgain}>Try again</button>
            </Match>
            <Match when={server.error()}>
              <p class="error small" role="alert">
                {server.error()}
              </p>
              <button onClick={findServer}>Check the server again</button>
            </Match>
            <Match when={!info()}>
              <p class="muted">Checking the server…</p>
            </Match>
            <Match when={usePassword() && hasPassword()}>
              <form
                class="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void signIn(() => signInAgainPassword(props.user.account_id, password()));
                }}
              >
                <input
                  type="password"
                  value={password()}
                  onInput={(e) => setPassword(e.currentTarget.value)}
                  placeholder="Password"
                  aria-label="Password"
                  autocomplete="current-password"
                  disabled={busy()}
                />
                <button type="submit" class="primary" disabled={busy() || !password()}>
                  {busy() ? "Signing in…" : "Sign in again"}
                </button>
              </form>
              <Show when={info()?.supports_oauth}>
                <button class="link" onClick={() => setUsePassword(false)} disabled={busy()}>
                  Use your browser instead
                </button>
              </Show>
            </Match>
            <Match when={info()?.supports_oauth}>
              <button class="primary" onClick={() => signIn(() => signInAgainOAuth(props.user.account_id))} disabled={busy()}>
                {busy() ? "Waiting for the browser…" : "Sign in again"}
              </button>
              <Show when={hasPassword()}>
                <button class="link" onClick={() => setUsePassword(true)} disabled={busy()}>
                  Use a password instead
                </button>
              </Show>
            </Match>
            <Match when={info()}>
              <p class="error small" role="alert">
                This server offers no way to sign in that Hearth supports.
              </p>
            </Match>
          </Switch>
          <div class="modal-actions">
            <button class="link" onClick={() => setDeleting(true)} disabled={busy()}>
              Delete data…
            </button>
            <button class="link" onClick={() => props.onLater()} disabled={busy()}>
              Not now
            </button>
          </div>
        </Match>
      </Switch>
    </Modal>
  );
}
