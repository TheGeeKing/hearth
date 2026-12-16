// Settings page: what others and the homeserver learn from us, and who we ignore.
import { createSignal, For, Show } from "solid-js";
import { getSettings, ignoredUsers, setPrivateReceipts, stopIgnoring } from "../lib/api";
import { UserAvatar } from "../Avatar";
import { userName } from "../lib/people";
import { prefs, setPref } from "../lib/prefs";
import { Async, Toggle, useAction } from "../ui";

function PrivateReceipts() {
  const [settings, setSettings] = createSignal(getSettings);
  const { error, run } = useAction();

  return (
    <Async loading={<p class="muted">Loading…</p>} failed="Could not load the settings">
      <Toggle
        title="Private read receipts"
        description="Others no longer see which messages you have read. Your homeserver still knows, so rooms are marked as read on your other devices too. You keep seeing other people's receipts. Applies to every account in Hearth."
        checked={settings().private_receipts}
        onChange={(v) => run(async () => setSettings(await setPrivateReceipts(v)))}
      />
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </Async>
  );
}

function IgnoredPeople() {
  const [ignored, setIgnored] = createSignal(ignoredUsers);
  const { busy, error, run } = useAction();

  return (
    <>
      <h3 class="settings-subheading">Ignored people</h3>
      <p class="muted small">
        You don't see what they send, in any room. They aren't told. The list is kept on your homeserver, for this
        account. To ignore someone, right-click their name.
      </p>
      <Async loading={<p class="muted">Loading…</p>} failed="Could not load the list">
        <Show when={ignored().length > 0} fallback={<p class="muted">You aren't ignoring anyone.</p>}>
          <ul class="session-list">
            <For each={ignored()}>
              {(userId) => (
                <li class="session-row">
                  <UserAvatar userId={userId} size={32} />
                  <div class="session-main">
                    <strong>{userName(userId)}</strong>
                    <div class="muted small">{userId}</div>
                  </div>
                  <button
                    type="button"
                    disabled={busy()}
                    aria-label={`Stop ignoring ${userName(userId)}`}
                    onClick={() => run(async () => setIgnored(await stopIgnoring(userId)))}
                  >
                    Stop ignoring
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={error()}>
          <p class="error small">{error()}</p>
        </Show>
      </Async>
    </>
  );
}

export default function PrivacySettings() {
  return (
    <>
      <Toggle
        title="Let others see when you are typing"
        description="Rooms show a typing notice while you write. Turn this off to type without anyone knowing."
        checked={prefs().sendTyping}
        onChange={(v) => setPref("sendTyping", v)}
      />
      <PrivateReceipts />
      <Toggle
        title="Show link previews"
        description="Cards under messages with a link. Your homeserver fetches each page, so it sees which links you view; the linked site never sees your address."
        checked={prefs().linkPreviews}
        onChange={(v) => setPref("linkPreviews", v)}
      />
      <Toggle
        title="Link previews in encrypted rooms"
        description="Off by default. Your homeserver can't read encrypted messages, but a preview makes it fetch the link, so it learns every link shared in the room (and who views it). Turn this on only if you trust your homeserver with that."
        checked={prefs().encryptedLinkPreviews}
        onChange={(v) => setPref("encryptedLinkPreviews", v)}
      />
      <IgnoredPeople />
    </>
  );
}
