// Settings page for key backup and the recovery key.
import { createSignal, Show } from "solid-js";
import { createQuery } from "./lib/query";
import {
  enableKeyBackup,
  keyBackupStatus,
  resetRecoveryKey,
  turnOffRecovery,
} from "./lib/api";
import { RecoveryKeyDialog, SetupRecoveryDialog } from "./Encryption";
import { Modal, useAction } from "./ui";

export default function EncryptionSettings() {
  const [status, { refetch }] = createQuery(keyBackupStatus);
  const [dialog, setDialog] = createSignal<"setup" | "unlock" | "reset" | "off" | null>(null);
  const [newKey, setNewKey] = createSignal<string | null>(null);
  const [copied, setCopied] = createSignal(false);
  const { busy, error, run, setError } = useAction();

  function close() {
    setDialog(null);
    setNewKey(null);
    setCopied(false);
    setError("");
    refetch();
  }

  async function startBackup() {
    if (await run(enableKeyBackup)) refetch();
  }

  async function reset() {
    const key = await run(resetRecoveryKey);
    if (key) setNewKey(key);
  }

  async function turnOff() {
    if (await run(turnOffRecovery)) close();
  }

  return (
    <>
      <p class="muted">
        Your message keys can be backed up on your homeserver, encrypted with a recovery key. With
        the key you can read your history on a new session, even if you lose every device.
      </p>
      <Show when={status.error}>
        <p class="error small">Could not read the backup state: {String(status.error)}</p>
      </Show>
      <Show when={status()}>
        {(s) => (
          <>
            <dl class="account-details">
              <dt>Recovery</dt>
              <dd>
                {{
                  enabled: "On",
                  disabled: "Off",
                  incomplete: "On, but not unlocked on this session",
                  unknown: "Checking…",
                }[s().recovery]}
              </dd>
              <dt>Key backup</dt>
              <dd>
                {s().busy
                  ? "Syncing keys…"
                  : s().backup_active
                    ? "Active: this session backs up its keys"
                    : s().backup_on_server
                      ? "Exists on the server, not active on this session"
                      : "None"}
              </dd>
            </dl>

            <div class="row">
              <Show when={s().recovery === "disabled"}>
                <button class="primary" onClick={() => setDialog("setup")}>
                  Set up recovery
                </button>
              </Show>
              <Show when={s().recovery === "incomplete"}>
                <button class="primary" onClick={() => setDialog("unlock")}>
                  Enter recovery key
                </button>
              </Show>
              <Show when={s().recovery === "enabled" && !s().backup_active && !s().busy}>
                <button class="primary" disabled={busy()} onClick={startBackup}>
                  {busy() ? "Starting…" : "Start backing up keys"}
                </button>
              </Show>
              <Show when={s().recovery === "enabled"}>
                <button onClick={() => setDialog("reset")}>Change recovery key</button>
                <button class="danger" onClick={() => setDialog("off")}>
                  Turn off recovery
                </button>
              </Show>
            </div>
            <Show when={!dialog() && error()}>
              <p class="error small">{error()}</p>
            </Show>
          </>
        )}
      </Show>

      <Show when={dialog() === "setup"}>
        <SetupRecoveryDialog onClose={close} />
      </Show>
      <Show when={dialog() === "unlock"}>
        <RecoveryKeyDialog onClose={close} />
      </Show>

      <Show when={dialog() === "reset"}>
        <Modal title="Change recovery key" onClose={newKey() ? undefined : close}>
          <Show
            when={newKey()}
            fallback={
              <>
                <p class="muted">
                  This makes a new recovery key. The old one stops working, so anything you saved
                  it in is out of date.
                </p>
                <Show when={error()}>
                  <p class="error small">{error()}</p>
                </Show>
                <div class="modal-actions">
                  <button type="button" class="link" onClick={close} disabled={busy()}>
                    Cancel
                  </button>
                  <button type="button" onClick={reset} disabled={busy()}>
                    {busy() ? "Working…" : "Make a new key"}
                  </button>
                </div>
              </>
            }
          >
            <p class="muted">Save this key now. It is not shown again.</p>
            <code class="recovery-key">{newKey()}</code>
            <div class="modal-actions">
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(newKey() ?? "");
                  setCopied(true);
                }}
              >
                {copied() ? "Copied" : "Copy"}
              </button>
              <button type="button" class="primary" onClick={close}>
                I saved it
              </button>
            </div>
          </Show>
        </Modal>
      </Show>

      <Show when={dialog() === "off"}>
        <Modal title="Turn off recovery" onClose={close}>
          <p class="muted">
            This deletes the key backup and your recovery key from the server. Messages whose keys
            exist only in the backup can no longer be read on a new session. Sessions you are
            already signed in to keep what they have.
          </p>
          <Show when={error()}>
            <p class="error small">{error()}</p>
          </Show>
          <div class="modal-actions">
            <button type="button" class="link" onClick={close} disabled={busy()}>
              Cancel
            </button>
            <button type="button" class="danger" onClick={turnOff} disabled={busy()}>
              {busy() ? "Turning off…" : "Turn off"}
            </button>
          </div>
        </Modal>
      </Show>
    </>
  );
}
