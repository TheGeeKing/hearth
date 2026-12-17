// Settings: a full-screen, Discord-style menu with a category list on the left.
import { createMemo, createSignal, For, Loading, onCleanup, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  disablePush,
  enablePush,
  getSettings,
  pushStatus,
  setGifKey,
  startSearchIndex,
  updateDesktopSettings,
  updateSettings,
  type GifProvider,
  type GifRating,
  type GifSendMode,
  type Settings,
  type UserInfo,
} from "./lib/api";
import { avatarColor, initials } from "./lib/format";
import { ArrowLeftIcon, CloseIcon } from "./icons";
import { prefs, setPref, type AnimatedImages, type SpaceSort } from "./lib/prefs";
import { Async, Toggle, useAction, useEscape } from "./ui";
import PushSettingsPanel from "./PushSettings";
import SessionsSettings from "./SessionsSettings";
import EncryptionSettings from "./EncryptionSettings";
import { checkForUpdate, installUpdate, RELEASES_URL, updateState } from "./lib/updater";
import { isMobile, isNarrow, NARROW_QUERY } from "./lib/platform";
import { closeOnBack } from "./lib/backClose";
import { getVersion } from "@tauri-apps/api/app";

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

type PageId = "account" | "sessions" | "backup" | "notifications" | "rooms" | "gifs" | "stickers" | "about";

const NAV: { heading: string; pages: { id: PageId; label: string }[] }[] = [
  { heading: "User settings", pages: [
      { id: "account", label: "My account" },
      { id: "sessions", label: "Sessions" },
      { id: "backup", label: "Key backup" },
    ] },
  {
    heading: "App settings",
    pages: [
      { id: "notifications", label: isMobile ? "Notifications" : "Notifications & tray" },
      { id: "rooms", label: "Rooms & spaces" },
      { id: "gifs", label: "GIFs" },
      { id: "stickers", label: "Stickers & emoji" },
      { id: "about", label: "About & updates" },
    ],
  },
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

function SettingsPage(props: { title: string; children: JSX.Element }) {
  return (
    <section class="settings-page">
      <h2>{props.title}</h2>
      {props.children}
    </section>
  );
}

/** Android: get messages while Hearth is closed, through a UnifiedPush app. */
function BackgroundDelivery() {
  const [status, setStatus] = createSignal(pushStatus);
  const [chosen, setChosen] = createSignal("");
  const { error, run } = useAction();

  /** The push app answers some time after we sign up: ask until it has, for a minute. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  function refreshSoon(left = 24) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const s = await pushStatus();
      setStatus(s);
      if (s.distributor && !s.ready && !s.error && left > 1) refreshSoon(left - 1);
    }, 2500);
  }

  return (
    <Async loading={<p class="muted">Loading…</p>} failed="Could not load the push settings">
      <Show when={status()}>
        {(s) => (
          <>
            <Show when={s().distributors.length > 1 && !s().distributor}>
              <label class="field">
                <span class="muted small">Push app to use</span>
                <select value={chosen()} onChange={(e) => setChosen(e.currentTarget.value)}>
                  <option value="">{s().distributors[0]}</option>
                  <For each={s().distributors.slice(1)}>{(d) => <option value={d}>{d}</option>}</For>
                </select>
              </label>
            </Show>
            <Toggle
              title="Get messages while Hearth is closed"
              description={
                s().distributors.length === 0 && !s().distributor
                  ? "Needs a UnifiedPush app such as ntfy: install one, then turn this on. Android then wakes Hearth for new messages, with no permanent notification. Notifications only say there is something new; the sender and text stay private, and the UnifiedPush project's public gateway only sees room and event ids."
                  : s().distributor && !s().ready
                    ? `Waiting for ${s().distributor}…`
                    : s().ready
                      ? `On, through ${s().distributor}. Notifications only say there is something new.`
                      : "Android wakes Hearth for new messages, with no permanent notification. Notifications only say there is something new; the sender and text stay private."
              }
              checked={!!s().distributor}
              onChange={(on) =>
                run(async () => {
                  if (on) await enablePush(chosen() || undefined);
                  else await disablePush();
                  setStatus(await pushStatus());
                  refreshSoon();
                })
              }
            />
            <Show when={s().error}>
              <p class="error small">Push problem: {s().error}</p>
            </Show>
            <Show when={error()}>
              <p class="error small">{error()}</p>
            </Show>
          </>
        )}
      </Show>
    </Async>
  );
}

function DesktopSettings() {
  const [settings, setSettings] = createSignal(getSettings);
  const { error, run } = useAction();

  function change(patch: Partial<Pick<Settings, "notifications" | "close_to_tray">>) {
    const s = { ...settings(), ...patch };
    run(async () =>
      setSettings(
        await updateDesktopSettings({ notifications: s.notifications, closeToTray: s.close_to_tray }),
      ),
    );
  }

  return (
    <Async loading={<p class="muted">Loading…</p>} failed="Could not load the settings">
    <Show when={settings()}>
      {(s) => (
        <>
          <Toggle
            title={isMobile ? "Notifications" : "Desktop notifications"}
            description="A pop-up for new messages and invites, following your account's notification rules (muted rooms stay silent). Nothing shows for the room you are looking at. Message text appears in the pop-up, including from encrypted rooms."
            checked={s().notifications}
            onChange={(v) => change({ notifications: v })}
          />
          <Show when={isMobile}>
            <BackgroundDelivery />
          </Show>
          <Toggle
            title={isMobile ? "Stay connected in the background" : "Keep running in the system tray when closed"}
            description={
              isMobile
                ? "Another way to get messages while Hearth is closed, for phones without a push app: Hearth stays connected, and Android shows a quiet \"Connected to receive messages\" notification while this is on. It uses more battery."
                : "Closing the window hides Hearth in the tray so notifications keep arriving. Reopen it from the tray icon (its menu has Open Hearth and Quit). Some Linux desktops show no tray icon without an extension, so this is off by default there."
            }
            checked={s().close_to_tray}
            onChange={(v) => change({ close_to_tray: v })}
          />
          <Show when={error()}>
            <p class="error small">{error()}</p>
          </Show>
        </>
      )}
    </Show>
    </Async>
  );
}

function GifSettings() {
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
            Keys are kept in the Windows Credential Manager. Searches go from this app straight to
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

function AboutSettings() {
  const version = createMemo(getVersion);
  const state = updateState;
  return (
    <>
      <p>
        Hearth <strong><Loading fallback="">{version()}</Loading></strong>
      </p>
      <Show when={!isMobile}>
      <div class="settings-row">
        <button
          onClick={() => checkForUpdate()}
          disabled={state().kind === "checking" || state().kind === "installing"}
        >
          {state().kind === "checking" ? "Checking…" : "Check for updates"}
        </button>
        <Show when={state().kind === "available"}>
          <button class="primary" onClick={installUpdate}>
            Update and restart
          </button>
        </Show>
      </div>
      <Show when={state().kind === "up-to-date"}>
        <p class="muted small">You're on the latest version.</p>
      </Show>
      <Show when={state().kind === "available"}>
        <p class="muted small">A new version is available.</p>
      </Show>
      <Show when={state().kind === "manual"}>
        <p class="muted small">
          A new version is available. Update it with your package manager, or see the{" "}
          <button type="button" class="link" onClick={() => openUrl(RELEASES_URL).catch(() => {})}>
            release page
          </button>
          .
        </p>
      </Show>
      <Show when={(state() as { message?: string }).message}>
        <p class="error small">Could not check for updates: {(state() as { message?: string }).message}</p>
      </Show>
      </Show>
    </>
  );
}

export default function SettingsDialog(props: {
  user: UserInfo;
  onSignOut: () => void;
  onOpenStore: () => void;
  onClose: () => void;
}) {
  const [page, setPage] = createSignal<PageId>("account");
  // A phone shows the list of sections first, then one section over it.
  const [narrow, setNarrow] = createSignal(isNarrow());
  const [pageOpen, setPageOpen] = createSignal(false);
  const pageLabel = () => NAV.flatMap((g) => g.pages).find((p) => p.id === page())?.label ?? "";
  /** Lets the system back button close the open section first (phones). */
  let releasePage: (() => void) | undefined;
  onCleanup(() => releasePage?.());

  function openPage(id: PageId) {
    setPage(id);
    if (!narrow()) return;
    setPageOpen(true);
    releasePage = closeOnBack(() => {
      releasePage = undefined;
      setPageOpen(false);
    });
  }

  function closePage() {
    releasePage?.();
    releasePage = undefined;
    setPageOpen(false);
  }

  onSettled(() => {
    let release = closeOnBack(() => props.onClose());
    // The window can be resized, or the phone turned, while this is open.
    const media = window.matchMedia?.(NARROW_QUERY);
    const changed = () => {
      closePage();
      release();
      release = closeOnBack(() => props.onClose());
      setNarrow(isNarrow());
    };
    media?.addEventListener?.("change", changed);
    return () => {
      media?.removeEventListener?.("change", changed);
      release();
    };
  });
  useEscape(() => props.onClose());

  return (
    <div
      class={["settings-screen", { narrow: narrow(), "page-open": pageOpen() }]}
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
    >
      <nav class="settings-nav">
        <Show when={narrow()}>
          <header class="settings-phone-header">
            <h1>Settings</h1>
            <button class="icon-button" title="Close settings" aria-label="Close settings" onClick={() => props.onClose()}>
              <CloseIcon size={22} />
            </button>
          </header>
        </Show>
        <div class="settings-nav-inner">
          <For each={NAV}>
            {(group) => (
              <>
                <h3 class="settings-nav-heading">{group.heading}</h3>
                <For each={group.pages}>
                  {(p) => (
                    <button
                      class={["settings-nav-item", { active: page() === p.id }]}
                      onClick={() => openPage(p.id)}
                    >
                      {p.label}
                    </button>
                  )}
                </For>
                <div class="settings-nav-separator" />
              </>
            )}
          </For>
          <button class="settings-nav-item danger" onClick={() => props.onSignOut()}>
            Sign out
          </button>
        </div>
      </nav>

      <main class="settings-content">
        <Show when={narrow()}>
          <header class="settings-phone-header">
            <button class="icon-button" title="Back to settings" aria-label="Back to settings" onClick={closePage}>
              <ArrowLeftIcon size={22} />
            </button>
            <h1>{pageLabel()}</h1>
          </header>
        </Show>
        <div class="settings-content-inner">
          <Show when={page() === "account"}>
            <SettingsPage title="My account">
              <div class="account-card">
                <span class="avatar large" style={{ background: avatarColor(props.user.user_id) }}>
                  {initials(props.user.user_id.slice(1))}
                </span>
                <div>
                  <strong>{props.user.user_id.slice(1).split(":")[0]}</strong>
                  <div class="muted">{props.user.user_id}</div>
                </div>
              </div>
              <dl class="account-details">
                <dt>User ID</dt>
                <dd>{props.user.user_id}</dd>
                <dt>Device ID</dt>
                <dd>{props.user.device_id}</dd>
              </dl>
              <button class="danger" onClick={() => props.onSignOut()}>
                Sign out
              </button>
            </SettingsPage>
          </Show>

          <Show when={page() === "sessions"}>
            <SettingsPage title="Sessions">
              <SessionsSettings />
            </SettingsPage>
          </Show>

          <Show when={page() === "backup"}>
            <SettingsPage title="Key backup">
              <EncryptionSettings />
            </SettingsPage>
          </Show>

          <Show when={page() === "notifications"}>
            <SettingsPage title={isMobile ? "Notifications" : "Notifications & tray"}>
              <DesktopSettings />
              <PushSettingsPanel />
            </SettingsPage>
          </Show>

          <Show when={page() === "rooms"}>
            <SettingsPage title="Rooms & spaces">
              <label class="settings-field">
                <span>Order of spaces</span>
                <select
                  value={prefs().spaceSort}
                  onChange={(e) => setPref("spaceSort", e.currentTarget.value as SpaceSort)}
                >
                  <option value="manual">My order (drag them on the left)</option>
                  <option value="recent">Most recent message first</option>
                </select>
                <span class="muted small">
                  With "My order", drag a space icon up or down to move it. New spaces go last.
                </span>
              </label>
              <Toggle
                title="Hide rooms that belong to a space"
                description="The Rooms view (#) then only lists rooms outside your spaces, and its unread badge ignores them. Space rooms stay under their space icon."
                checked={prefs().hideSpaceRooms}
                onChange={(v) => setPref("hideSpaceRooms", v)}
              />
              <Toggle
                title="Show link previews"
                description="Cards under messages with a link. Your homeserver fetches each page, so it sees which links you view; the linked site never sees your address."
                checked={prefs().linkPreviews}
                onChange={(v) => setPref("linkPreviews", v)}
              />
              <label class="settings-field">
                <span>Seen by</span>
                <select
                  value={prefs().readByStyle}
                  onChange={(e) => setPref("readByStyle", e.currentTarget.value as "avatars" | "text")}
                >
                  <option value="avatars">Profile pictures</option>
                  <option value="text">Text</option>
                </select>
                <span class="muted small">
                  Who has read a message. Hover or click the pictures to see every name.
                </span>
              </label>
              <Show when={prefs().readByStyle === "avatars"}>
                <label class="settings-field">
                  <span>Picture size: {prefs().readByAvatarSize}px</span>
                  <input
                    type="range"
                    min="14"
                    max="20"
                    step="1"
                    value={prefs().readByAvatarSize}
                    onInput={(e) => setPref("readByAvatarSize", Number(e.currentTarget.value))}
                  />
                </label>
              </Show>
              <Toggle
                title="Let others see when you are typing"
                description="Rooms show a typing notice while you write. Turn this off to type without anyone knowing."
                checked={prefs().sendTyping}
                onChange={(v) => setPref("sendTyping", v)}
              />
              <Toggle
                title="Search your messages"
                description="Keeps an index of your messages on this computer so you can search them, typos and all. The index is encrypted on disk, with a key in the Windows Credential Manager. While Hearth runs, it is read in memory, including messages from encrypted rooms. Turning this off deletes the index."
                checked={prefs().searchIndex}
                onChange={(v) => {
                  setPref("searchIndex", v);
                  startSearchIndex(v, prefs().searchHistory).catch((e) => console.warn("search index", e));
                }}
              />
              <Toggle
                title="Index older messages in the background"
                description="Reads the last 3 months of each room, slowly, so older messages can be found too. It uses some network and your homeserver sees the requests."
                checked={prefs().searchHistory}
                onChange={(v) => {
                  setPref("searchHistory", v);
                  if (v) startSearchIndex(prefs().searchIndex, true).catch((e) => console.warn("search index", e));
                }}
              />
              <Toggle
                title="Link previews in encrypted rooms"
                description="Off by default. Your homeserver can't read encrypted messages, but a preview makes it fetch the link, so it learns every link shared in the room (and who views it). Turn this on only if you trust your homeserver with that."
                checked={prefs().encryptedLinkPreviews}
                onChange={(v) => setPref("encryptedLinkPreviews", v)}
              />
            </SettingsPage>
          </Show>

          <Show when={page() === "gifs"}>
            <SettingsPage title="GIFs">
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
              <GifSettings />
            </SettingsPage>
          </Show>

          <Show when={page() === "about"}>
            <SettingsPage title="About & updates">
              <AboutSettings />
            </SettingsPage>
          </Show>

          <Show when={page() === "stickers"}>
            <SettingsPage title="Stickers & emoji">
              <p class="muted">Browse, add and remove sticker and emoji packs.</p>
              <button onClick={() => props.onOpenStore()}>Open the pack store</button>
            </SettingsPage>
          </Show>
        </div>

        <button
          class="settings-close"
          title="Close (Esc)"
          aria-label="Close settings"
          onClick={() => props.onClose()}
        >
          <span class="settings-close-circle">
            <CloseIcon size={18} />
          </span>
          <span class="settings-close-label">ESC</span>
        </button>
      </main>
    </div>
  );
}
