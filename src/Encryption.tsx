import { createSignal, For, Match, Show, Switch } from "solid-js";
import { Modal, useAction } from "./ui";
import {
  acceptVerification,
  cancelVerification,
  confirmVerification,
  recoverWithKey,
  rejectVerification,
  setupRecovery,
  startEmojiVerification,
  verifyThisDevice,
  type EncryptionStatus,
  type Verification,
} from "./lib/api";

export type Dialog = "recovery-key" | "setup-recovery" | null;

/** Thin bar above the timeline when encryption needs attention. */
export function EncryptionBanner(props: {
  status: EncryptionStatus | null;
  onOpen: (dialog: Dialog) => void;
}) {
  const { busy, error, run } = useAction();
  const s = () => props.status;

  return (
    <Switch>
      <Match when={s()?.verified === false}>
        <div class="banner warning">
          <span>
            This device isn't verified yet, so older encrypted messages can't be read.
          </span>
          <span class="banner-actions">
            <button disabled={busy()} onClick={() => run(verifyThisDevice)}>
              Verify with another device
            </button>
            <button disabled={busy()} onClick={() => props.onOpen("recovery-key")}>
              Use recovery key
            </button>
          </span>
          <Show when={error()}>
            <span class="error small">{error()}</span>
          </Show>
        </div>
      </Match>
      <Match when={s()?.verified && s()?.recovery === "incomplete"}>
        <div class="banner">
          <span>Enter your recovery key to finish restoring your encryption keys.</span>
          <button onClick={() => props.onOpen("recovery-key")}>Use recovery key</button>
        </div>
      </Match>
      <Match when={s()?.verified && s()?.recovery === "disabled"}>
        <div class="banner">
          <span>Set up recovery so you never lose access to your encrypted messages.</span>
          <button onClick={() => props.onOpen("setup-recovery")}>Set up</button>
        </div>
      </Match>
    </Switch>
  );
}

export function RecoveryKeyDialog(props: { onClose: () => void }) {
  const [key, setKey] = createSignal("");
  const [show, setShow] = createSignal(false);
  const { busy, error, run } = useAction();

  async function submit() {
    const status = await run(() => recoverWithKey(key()));
    if (status) props.onClose();
  }

  return (
    <Modal title="Use your recovery key">
      <p class="muted">
        Enter the recovery key (or security phrase) you saved when you set up encryption in
        Element or another app. It unlocks your message history on this device.
      </p>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          type={show() ? "text" : "password"}
          value={key()}
          onInput={(e) => setKey(e.currentTarget.value)}
          placeholder="EsTc 1234 …"
          autocomplete="off"
          spellcheck="false"
          disabled={busy()}
          autofocus
        />
        <label class="small muted">
          <input type="checkbox" checked={show()} onChange={(e) => setShow(e.currentTarget.checked)} />{" "}
          Show key
        </label>
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
        <div class="modal-actions">
          <button type="button" class="link" onClick={() => props.onClose()} disabled={busy()}>
            Cancel
          </button>
          <button type="submit" disabled={busy() || !key().trim()}>
            {busy() ? "Unlocking…" : "Unlock"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SetupRecoveryDialog(props: { onClose: () => void }) {
  const [recoveryKey, setRecoveryKey] = createSignal<string | null>(null);
  const [copied, setCopied] = createSignal(false);
  const { busy, error, run } = useAction();

  async function create() {
    const key = await run(setupRecovery);
    if (key) setRecoveryKey(key);
  }

  async function copy() {
    await navigator.clipboard.writeText(recoveryKey() ?? "");
    setCopied(true);
  }

  return (
    <Modal title="Set up recovery">
      <Show
        when={recoveryKey()}
        fallback={
          <>
            <p class="muted">
              This creates a recovery key and backs up your encryption keys on your server,
              encrypted with it. With the key you can read your messages on any new device.
            </p>
            <Show when={error()}>
              <p class="error small">{error()}</p>
            </Show>
            <div class="modal-actions">
              <button class="link" onClick={props.onClose} disabled={busy()}>
                Cancel
              </button>
              <button onClick={create} disabled={busy()}>
                {busy() ? "Creating…" : "Create recovery key"}
              </button>
            </div>
          </>
        }
      >
        {(key) => (
          <>
            <p>
              Save this key somewhere safe, like a password manager. It is shown only once.
            </p>
            <code class="recovery-key">{key()}</code>
            <div class="modal-actions">
              <button onClick={copy}>{copied() ? "Copied" : "Copy"}</button>
              <button onClick={props.onClose}>I've saved it</button>
            </div>
          </>
        )}
      </Show>
    </Modal>
  );
}

export function VerificationDialog(props: { verification: Verification; onClose: () => void }) {
  const v = () => props.verification;
  const { busy, error, run } = useAction();
  const other = () => (v().is_self ? (v().other_device ?? "your other device") : v().other_user);

  async function cancel() {
    await run(cancelVerification);
    props.onClose();
  }

  return (
    <Modal title={v().is_self ? "Verify device" : "Verify user"}>
      <Switch>
        <Match when={v().stage === "requested" && !v().we_started}>
          <Show
            when={v().is_self}
            fallback={
              <p>
                <strong>{v().other_user}</strong> wants to verify you.
              </p>
            }
          >
            <p>
              <strong>{other()}</strong> ({v().other_user}) wants to verify this device.
            </p>
          </Show>
          <div class="modal-actions">
            <button class="link" onClick={cancel} disabled={busy()}>
              Decline
            </button>
            <button onClick={() => run(acceptVerification)} disabled={busy()}>
              Accept
            </button>
          </div>
        </Match>
        <Match when={v().stage === "requested"}>
          <Show
            when={v().is_self}
            fallback={
              <>
                <p>
                  <strong>{v().other_user}</strong> needs to accept the request in your direct chat.
                </p>
                <p class="muted small">Waiting for them…</p>
              </>
            }
          >
            <p>
              Open Element (or another app where you're signed in) and accept the verification
              request there.
            </p>
            <p class="muted small">Waiting for your other device…</p>
          </Show>
          <div class="modal-actions">
            <button class="link" onClick={cancel}>
              Cancel
            </button>
          </div>
        </Match>
        <Match when={v().stage === "ready" && !v().we_started}>
          <p>Compare emoji with {other()} to finish.</p>
          <div class="modal-actions">
            <button class="link" onClick={cancel} disabled={busy()}>
              Cancel
            </button>
            <button onClick={() => run(startEmojiVerification)} disabled={busy()}>
              Compare emoji
            </button>
          </div>
        </Match>
        <Match when={v().stage === "ready" || v().stage === "starting"}>
          <p class="muted">Starting…</p>
          <div class="modal-actions">
            <button class="link" onClick={cancel}>
              Cancel
            </button>
          </div>
        </Match>
        <Match when={v().stage === "emojis"}>
          <p>Check that these emoji appear in the same order on {other()}:</p>
          <Show
            when={v().emojis.length > 0}
            fallback={<p class="decimals">{v().decimals?.join(" – ")}</p>}
          >
            <div class="sas-grid">
              <For each={v().emojis}>
                {(e) => (
                  <div class="emoji">
                    <span class="emoji-symbol">{e.symbol}</span>
                    <span class="small">{e.description}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <div class="modal-actions">
            <button class="danger" onClick={() => run(rejectVerification)} disabled={busy()}>
              They don't match
            </button>
            <button onClick={() => run(confirmVerification)} disabled={busy()}>
              They match
            </button>
          </div>
        </Match>
        <Match when={v().stage === "confirmed"}>
          <p class="muted">Waiting for {other()} to confirm…</p>
        </Match>
        <Match when={v().stage === "done"}>
          <p>
            {v().is_self
              ? "✅ Verified. Your keys will now sync to this device."
              : `✅ Verified ${v().other_user}.`}
          </p>
          <div class="modal-actions">
            <button onClick={() => props.onClose()}>Done</button>
          </div>
        </Match>
        <Match when={v().stage === "cancelled"}>
          <p>Verification was cancelled{v().reason ? `: ${v().reason}` : "."}</p>
          <div class="modal-actions">
            <button onClick={() => props.onClose()}>Close</button>
          </div>
        </Match>
      </Switch>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </Modal>
  );
}
