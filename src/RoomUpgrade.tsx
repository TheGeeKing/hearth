// Moving a room to a newer room version, and the notice shown in a room that
// was already replaced.
import { createMemo, createSignal, Errored, For, Loading, Show } from "solid-js";
import { roomUpgradeInfo, upgradeRoom } from "./lib/api";
import { Async, useAction } from "./ui";

/** Bar above a room that was replaced by another one. */
export function ReplacedBanner(props: { roomId: string; onOpen: (roomId: string) => void }) {
  const info = createMemo(() => roomUpgradeInfo(props.roomId));
  // Without the answer there is no banner to show.
  return (
    <Errored fallback={null}>
      <Loading>
        <Show when={info().successor}>
          {(next) => (
            <div class="banner">
              <span>This room was replaced by a new one. Nothing more will happen here.</span>
              <button onClick={() => props.onOpen(next())}>Go to the new room</button>
            </div>
          )}
        </Show>
      </Loading>
    </Errored>
  );
}

/** Version line and upgrade button, inside the room settings. */
export default function RoomUpgradeSection(props: {
  roomId: string;
  noun?: string;
  onUpgraded: (roomId: string) => void;
}) {
  const noun = () => props.noun ?? "room";
  const info = createMemo(() => roomUpgradeInfo(props.roomId));
  const [confirming, setConfirming] = createSignal(false);
  const [version, setVersion] = createSignal<string | null>(null);
  const { busy, error, run } = useAction();

  async function upgrade() {
    const next = await run(() => upgradeRoom(props.roomId, version()));
    if (next) props.onUpgraded(next);
  }

  return (
    <div class="profile-field">
      <span class="profile-label">Room version</span>
      <Async loading={<span class="muted small">Loading…</span>} failed="Could not load the room version">
      <Show when={info()}>
        {(i) => (
          <>
            <span>
              {i().version ?? "Unknown"}
              <Show when={i().version && i().version !== i().default_version}>
                <span class="muted small"> (your server now uses {i().default_version})</span>
              </Show>
            </span>
            <Show when={i().successor}>
              <span class="muted small">This {noun()} was already replaced by a newer one.</span>
            </Show>
            <Show when={!i().successor && i().can_upgrade && !confirming()}>
              <div class="row">
                <button type="button" onClick={() => setConfirming(true)}>
                  Upgrade this {noun()}…
                </button>
              </div>
            </Show>
            <Show when={!i().successor && !i().can_upgrade}>
              <span class="muted small">You don't have permission to upgrade this {noun()}.</span>
            </Show>
            <Show when={confirming()}>
              <div class="session-confirm">
                <p>
                  This creates a new {noun()} with the same settings and members' access, and closes
                  this one with a link to it. Messages stay here; they are not copied. Members
                  must move to the new {noun()}, and anyone who was not invited is left behind.
                </p>
                <label class="settings-field">
                  <span>New version</span>
                  <select onChange={(e) => setVersion(e.currentTarget.value)}>
                    <For each={i().available}>
                      {(o) => (
                        <option value={o.version} selected={o.version === i().default_version}>
                          {o.version}
                          {o.version === i().default_version ? " (recommended)" : ""}
                          {o.stable ? "" : " (unstable)"}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
                <div class="row">
                  <button type="button" class="danger" disabled={busy()} onClick={upgrade}>
                    {busy() ? "Upgrading…" : "Upgrade"}
                  </button>
                  <button type="button" disabled={busy()} onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            </Show>
          </>
        )}
      </Show>
      </Async>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </div>
  );
}
