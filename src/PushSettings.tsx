// What notifies you on this account. These are the account's push rules on the
// homeserver, so Element and other clients follow the same settings.
import { createSignal, For, Show } from "solid-js";
import { createQuery } from "./lib/query";
import {
  addPushKeyword,
  pushSettings,
  removePushKeyword,
  setPushDefault,
  setPushSwitch,
  type PushMode,
  type PushSettings,
  type PushSwitch,
} from "./lib/api";
import { Toggle, useAction } from "./ui";

const MODES: { id: PushMode; label: string }[] = [
  { id: "all", label: "Every message" },
  { id: "mentions", label: "Mentions and keywords only" },
  { id: "mute", label: "Nothing" },
];

const SWITCHES: { key: PushSwitch; title: string; description: string }[] = [
  { key: "mentions", title: "Mentions of you", description: "When someone pings you or uses your name." },
  { key: "room_mentions", title: "@room mentions", description: "When someone pings everyone in a room." },
  { key: "invites", title: "Invitations", description: "When you are invited to a room." },
  { key: "reactions", title: "Reactions", description: "When someone reacts to a message." },
  { key: "room_upgrades", title: "Room upgrades", description: "When a room you are in moves to a new one." },
  { key: "bot_notices", title: "Messages from bots", description: "Automated notices, such as from bridges and bots." },
];

export default function PushSettingsPanel() {
  const [settings, { mutate }] = createQuery(pushSettings);
  const [keyword, setKeyword] = createSignal("");
  const { busy, error, run } = useAction();

  const apply = (task: () => Promise<PushSettings>) => run(async () => mutate(await task()));

  return (
    <>
      <h3 class="settings-subheading">Account notification rules</h3>
      <p class="muted small">
        Saved on your homeserver, so they apply to every app you use with this account.
      </p>
      <Show when={settings.error}>
        <p class="error small">Could not load the rules: {String(settings.error)}</p>
      </Show>
      <Show when={settings()}>
        {(s) => (
          <>
            <Toggle
              title="Notifications for this account"
              description="Turn this off to silence everything, on every device."
              checked={s().enabled}
              onChange={(v) => apply(() => setPushSwitch("enabled", v))}
            />
            <fieldset class="settings-group" disabled={busy() || !s().enabled}>
              <label class="settings-field">
                <span>Chats with one other person</span>
                <select
                  value={s().one_to_one}
                  onChange={(e) => apply(() => setPushDefault(true, e.currentTarget.value as PushMode))}
                >
                  <For each={MODES}>{(m) => <option value={m.id}>{m.label}</option>}</For>
                </select>
              </label>
              <label class="settings-field">
                <span>Group rooms</span>
                <select
                  value={s().group}
                  onChange={(e) => apply(() => setPushDefault(false, e.currentTarget.value as PushMode))}
                >
                  <For each={MODES}>{(m) => <option value={m.id}>{m.label}</option>}</For>
                </select>
              </label>
              <For each={SWITCHES}>
                {(sw) => (
                  <Toggle
                    title={sw.title}
                    description={sw.description}
                    checked={s()[sw.key]}
                    onChange={(v) => apply(() => setPushSwitch(sw.key, v))}
                  />
                )}
              </For>

              <div class="settings-field keyword-field">
                <strong>Keywords</strong>
                <span class="muted small">
                  Words that notify you wherever they appear, in rooms set to mentions and keywords.
                </span>
                <div class="keyword-list">
                  <For each={s().keywords}>
                    {(k) => (
                      <span class="keyword-chip">
                        {k}
                        <button
                          type="button"
                          aria-label={`Remove ${k}`}
                          onClick={() => apply(() => removePushKeyword(k))}
                        >
                          ×
                        </button>
                      </span>
                    )}
                  </For>
                </div>
                <form
                  class="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const k = keyword().trim();
                    if (k) apply(() => addPushKeyword(k)).then(() => setKeyword(""));
                  }}
                >
                  <input
                    placeholder="Add a keyword"
                    maxlength={100}
                    value={keyword()}
                    onInput={(e) => setKeyword(e.currentTarget.value)}
                  />
                  <button type="submit" disabled={busy() || !keyword().trim()}>
                    Add
                  </button>
                </form>
              </div>
            </fieldset>
          </>
        )}
      </Show>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </>
  );
}
