// Settings page listing the account's sessions (devices), with rename, verify and remote sign-out.
import { createSignal, For, Show } from "solid-js";
import { createQuery } from "./lib/query";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  listDevices,
  renameDevice,
  signOutDevices,
  verifyDevice,
  type DeviceView,
} from "./lib/api";
import { formatStamp } from "./lib/format";
import { useAction } from "./ui";

function SessionRow(props: {
  device: DeviceView;
  oauth: boolean;
  canVerify: boolean;
  onChanged: () => void;
  onSignOut: (ids: string[]) => void;
}) {
  const [editing, setEditing] = createSignal(false);
  const [name, setName] = createSignal("");
  const { busy, error, run } = useAction();
  const d = () => props.device;

  async function save() {
    const ok = await run(async () => {
      await renameDevice(d().device_id, name());
      return true;
    });
    if (ok) {
      setEditing(false);
      props.onChanged();
    }
  }

  return (
    <li class="session-row">
      <div class="session-main">
        <Show
          when={editing()}
          fallback={
            <strong>
              {d().name || d().device_id}
              <Show when={d().current}>
                <span class="session-badge">This session</span>
              </Show>
              <Show when={d().verified}>
                <span class="session-badge ok">Verified</span>
              </Show>
            </strong>
          }
        >
          <form
            class="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (name().trim()) save();
            }}
          >
            <input
              maxlength={100}
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
              ref={(el) => queueMicrotask(() => el.select())}
            />
            <button type="submit" disabled={busy() || !name().trim()}>
              Save
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </form>
        </Show>
        <div class="muted small">
          {d().device_id}
          {d().last_seen ? ` · last seen ${formatStamp(d().last_seen!)}` : ""}
          {d().last_seen_ip ? ` · ${d().last_seen_ip}` : ""}
        </div>
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
      </div>
      <div class="session-actions">
        <button
          type="button"
          class="link small"
          onClick={() => {
            setName(d().name ?? "");
            setEditing(true);
          }}
        >
          Rename
        </button>
        <Show when={!d().current && !d().verified && props.canVerify}>
          <button type="button" class="link small" disabled={busy()} onClick={() => run(() => verifyDevice(d().device_id))}>
            Verify
          </button>
        </Show>
        <Show when={!d().current && !props.oauth}>
          <button type="button" class="link small danger" onClick={() => props.onSignOut([d().device_id])}>
            Sign out
          </button>
        </Show>
      </div>
    </li>
  );
}

export default function SessionsSettings() {
  const [list, { refetch }] = createQuery(listDevices);
  const [pending, setPending] = createSignal<string[] | null>(null);
  const [password, setPassword] = createSignal("");
  const [needPassword, setNeedPassword] = createSignal(false);
  const { busy, error, run } = useAction();

  const others = () => (list()?.devices ?? []).filter((d) => !d.current);
  const thisVerified = () => (list()?.devices ?? []).some((d) => d.current && d.verified);

  function cancel() {
    setPending(null);
    setNeedPassword(false);
    setPassword("");
  }

  async function confirm() {
    const ids = pending();
    if (!ids) return;
    const ok = await run(async () => {
      try {
        await signOutDevices(ids, needPassword() ? password() : undefined);
        return true;
      } catch (e) {
        if (!String(e).includes("password required")) throw e;
        setNeedPassword(true);
        return false;
      }
    });
    if (ok) {
      cancel();
      refetch();
    }
  }

  return (
    <>
      <p class="muted">
        Every place you are signed in. Sign out the ones you don't recognise, and verify your own
        to share encrypted history with them.
      </p>
      <Show when={list.error}>
        <p class="error small">Could not load sessions: {String(list.error)}</p>
      </Show>
      <Show when={list()}>
        {(data) => (
          <>
            <ul class="session-list">
              <For each={data().devices}>
                {(d) => (
                  <SessionRow
                    device={d}
                    oauth={data().oauth}
                    canVerify={thisVerified()}
                    onChanged={refetch}
                    onSignOut={(ids) => setPending(ids)}
                  />
                )}
              </For>
            </ul>
            <Show when={data().oauth && data().management_url}>
              <p class="muted small">
                This account signs in through your provider, which also manages its sessions.
              </p>
              <button type="button" onClick={() => openUrl(data().management_url!)}>
                Manage sessions on your account page
              </button>
            </Show>
            <Show when={!data().oauth && others().length > 0}>
              <button type="button" class="danger" onClick={() => setPending(others().map((d) => d.device_id))}>
                Sign out all other sessions
              </button>
            </Show>
          </>
        )}
      </Show>

      <Show when={pending()}>
        {(ids) => (
          <div class="session-confirm">
            <p>
              Sign out {ids().length === 1 ? "this session" : `${ids().length} sessions`}? It will
              need to sign in again.
            </p>
            <Show when={needPassword()}>
              <input
                type="password"
                autocomplete="current-password"
                placeholder="Your account password"
                value={password()}
                onInput={(e) => setPassword(e.currentTarget.value)}
              />
            </Show>
            <div class="row">
              <button
                type="button"
                class="danger"
                disabled={busy() || (needPassword() && !password())}
                onClick={confirm}
              >
                {busy() ? "Signing out…" : "Sign out"}
              </button>
              <button type="button" onClick={cancel}>
                Cancel
              </button>
            </div>
            <Show when={error()}>
              <p class="error small">{error()}</p>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}
