// Settings page: when GIFs play, and where they are searched for.
import { createSignal, For, Show } from "solid-js";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  getSettings,
  setGifKey,
  updateSettings,
  type GifProvider,
  type GifRating,
  type GifSendMode,
  type Settings,
} from "../lib/api";
import { credentialStore } from "../lib/platform";
import { prefs, setPref, type AnimatedImages } from "../lib/prefs";
import { Async, useAction } from "../ui";

const PROVIDERS: { id: GifProvider; name: string; signup: string; note: string }[] = [
  {
    id: "giphy",
    name: "GIPHY",
    signup: "https://developers.giphy.com/dashboard/",
    note: "Free beta key: 100 searches per hour. Shows “Powered by GIPHY”.",
  },
  {
    id: "klipy",
    name: "KLIPY",
    signup: "https://partner.klipy.com/",
    note: "Free test key: 100 requests per hour until production access is granted.",
  },
];

const RATINGS: { id: GifRating; label: string }[] = [
  { id: "g", label: "G — everyone" },
  { id: "pg", label: "PG" },
  { id: "pg-13", label: "PG-13" },
  { id: "r", label: "R — no filter" },
];

function KeyRow(props: {
  provider: (typeof PROVIDERS)[number];
  hasKey: boolean;
  onSaved: (s: Settings) => void;
}) {
  const [key, setKey] = createSignal("");
  const { busy, error, run } = useAction();

  async function save(value: string | null) {
    const saved = await run(() => setGifKey(props.provider.id, value));
    if (saved) {
      setKey("");
      props.onSaved(saved);
    }
  }

  return (
    <div class="settings-key">
      <div class="settings-key-head">
        <strong>{props.provider.name}</strong>
        <span class={["small", { muted: !props.hasKey }]}>
          {props.hasKey ? "✓ Key saved" : "No key"}
        </span>
        <button type="button" class="link small" onClick={() => openUrl(props.provider.signup)}>
          Get a key
        </button>
      </div>
      <p class="muted small">{props.provider.note}</p>
      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (key().trim()) save(key());
        }}
      >
        <input
          type="password"
          autocomplete="off"
          placeholder={props.hasKey ? "Replace the API key" : "Paste the API key"}
          value={key()}
          onInput={(e) => setKey(e.currentTarget.value)}
        />
        <button type="submit" disabled={busy() || !key().trim()}>
          {busy() ? "Checking…" : "Save"}
        </button>
        <Show when={props.hasKey}>
          <button type="button" class="danger" disabled={busy()} onClick={() => save(null)}>
            Remove
          </button>
        </Show>
      </form>
      <Show when={error()}>
        <p class="error small">{error()}</p>
      </Show>
    </div>
  );
}

function Providers() {
  const [settings, setSettings] = createSignal(getSettings);
  const { error, run } = useAction();

  function change(patch: Partial<Pick<Settings, "gif_provider" | "gif_send_mode" | "gif_rating">>) {
    const s = { ...settings(), ...patch };
    run(async () =>
      setSettings(
        await updateSettings({
          gifProvider: s.gif_provider,
          gifSendMode: s.gif_send_mode,
          gifRating: s.gif_rating,
        }),
      ),
    );
  }

  return (
    <Async loading={<p class="muted">Loading…</p>} failed="Could not load the settings">
    <Show when={settings()}>
      {(s) => (
        <div class="settings">
          <p class="muted small">
            Keys are kept in {credentialStore()}. Searches go from this app straight to
            the provider, which sees your search words and IP address.
          </p>
          <For each={PROVIDERS}>
            {(p) => (
              <KeyRow
                provider={p}
                hasKey={p.id === "giphy" ? s().has_giphy_key : s().has_klipy_key}
                onSaved={setSettings}
              />
            )}
          </For>

          <label class="settings-field">
            <span>Default provider</span>
            <select
              value={s().gif_provider}
              onChange={(e) => change({ gif_provider: e.currentTarget.value as GifProvider })}
            >
              <For each={PROVIDERS}>{(p) => <option value={p.id}>{p.name}</option>}</For>
            </select>
          </label>

          <label class="settings-field">
            <span>Content rating</span>
            <select
              value={s().gif_rating}
              onChange={(e) => change({ gif_rating: e.currentTarget.value as GifRating })}
            >
              <For each={RATINGS}>{(r) => <option value={r.id}>{r.label}</option>}</For>
            </select>
          </label>

          <fieldset class="settings-field">
            <legend>How GIFs are sent</legend>
            <label class="radio-option">
              <input
                type="radio"
                name="send-mode"
                checked={s().gif_send_mode === "upload"}
                onChange={() => change({ gif_send_mode: "upload" as GifSendMode })}
              />
              <span>
                Upload a copy to your homeserver
                <span class="muted small block">
                  Shows inline for everyone and is encrypted in encrypted rooms. Both providers'
                  terms ask apps not to re-host their GIFs.
                </span>
              </span>
            </label>
            <label class="radio-option">
              <input
                type="radio"
                name="send-mode"
                checked={s().gif_send_mode === "link"}
                onChange={() => change({ gif_send_mode: "link" as GifSendMode })}
              />
              <span>
                Send the provider's link
                <span class="muted small block">
                  Follows the providers' terms. Others see a link (or a link preview), and their
                  apps load it from the provider.
                </span>
              </span>
            </label>
          </fieldset>
          <Show when={error()}>
            <p class="error small">{error()}</p>
          </Show>
        </div>
      )}
    </Show>
    </Async>
  );
}

export default function GifSettings() {
  return (
    <>
      <label class="settings-field">
        <span>Animated images in the timeline</span>
        <select
          value={prefs().animatedImages}
          onChange={(e) => setPref("animatedImages", e.currentTarget.value as AnimatedImages)}
        >
          <option value="hover">Play while hovered</option>
          <option value="click">Play when clicked</option>
          <option value="always">Always play</option>
        </select>
        <span class="muted small">
          Until they play, GIFs and animated WebP show one still frame. That uses much less
          memory than playing every animation in the history.
        </span>
      </label>
      <Providers />
    </>
  );
}
