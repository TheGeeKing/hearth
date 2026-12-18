// Settings: a full-screen, Discord-style menu with a category list on the left.
// The pages are in src/settings/.
import { createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { UserInfo } from "./lib/api";
import { CloseIcon } from "./icons";
import { keepTabInside, useEscape } from "./ui";
import SessionsSettings from "./SessionsSettings";
import EncryptionSettings from "./EncryptionSettings";
import AboutSettings from "./settings/About";
import AccountSettings from "./settings/Account";
import AppearanceSettings from "./settings/Appearance";
import GifSettings from "./settings/Gifs";
import MessagesSettings from "./settings/Messages";
import NotificationSettings from "./settings/Notifications";
import PrivacySettings from "./settings/Privacy";
import RoomsSettings from "./settings/Rooms";
import { NAV, pageLabel, revealSetting, searchSettings, type Entry, type PageId } from "./settings/pages";
import "./styles/settings.css";

export default function SettingsDialog(props: {
  user: UserInfo;
  onSignOut: () => void;
  onOpenStore: () => void;
  onClose: () => void;
  /** The page shown first. */
  page?: PageId;
}) {
  const [page, setPage] = createSignal<PageId>(props.page ?? "account");
  const [query, setQuery] = createSignal("");
  const results = () => searchSettings(query());
  let screen!: HTMLDivElement;
  let content!: HTMLDivElement;
  let searchBox!: HTMLInputElement;

  useEscape(() => props.onClose());

  // The keyboard goes into the window, and back where it was afterwards.
  const before = document.activeElement;
  onSettled(() => {
    screen.focus();
  });
  onCleanup(() =>
    queueMicrotask(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus();
    }),
  );

  let searching: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(searching));
  /** Go to a setting found by the search, waiting for its page to load. */
  function show(entry: Entry) {
    setQuery("");
    setPage(entry.page);
    const until = Date.now() + 3000;
    const look = () => {
      if (!revealSetting(content, entry.title) && Date.now() < until) searching = setTimeout(look, 50);
    };
    clearTimeout(searching);
    searching = setTimeout(look, 0);
  }

  function moveInResults(e: KeyboardEvent) {
    if (e.key === "Escape" && query()) {
      // Empties the search first, then closes the settings.
      e.preventDefault();
      setQuery("");
      searchBox.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const stops = [searchBox, ...screen.querySelectorAll<HTMLElement>(".settings-result")];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    if (stops.length < 2 || at < 0) return;
    e.preventDefault();
    stops[Math.min(Math.max(at + (e.key === "ArrowDown" ? 1 : -1), 0), stops.length - 1)].focus();
  }

  const body: Record<PageId, () => JSX.Element> = {
    account: () => <AccountSettings user={props.user} onSignOut={props.onSignOut} />,
    sessions: () => <SessionsSettings />,
    backup: () => <EncryptionSettings />,
    privacy: () => <PrivacySettings />,
    appearance: () => <AppearanceSettings />,
    notifications: () => <NotificationSettings />,
    rooms: () => <RoomsSettings />,
    messages: () => <MessagesSettings />,
    gifs: () => <GifSettings />,
    stickers: () => (
      <>
        <p class="muted">Browse, add and remove sticker and emoji packs.</p>
        <button onClick={() => props.onOpenStore()}>Open the pack store</button>
      </>
    ),
    about: () => <AboutSettings />,
  };

  return (
    <div class="settings-screen" role="dialog" aria-modal="true" aria-label="Settings" tabindex={-1} ref={screen} onKeyDown={(e) => keepTabInside(e, screen)}>
      <nav class="settings-nav">
        <div class="settings-nav-inner" onKeyDown={moveInResults}>
          <form
            class="settings-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              const first = results()[0];
              if (first) show(first);
            }}
          >
            <input
              type="search"
              ref={searchBox}
              placeholder="Search settings"
              aria-label="Search settings"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </form>
          <Show
            when={query().trim()}
            fallback={
              <>
                <For each={NAV}>
                  {(group) => (
                    <>
                      <h3 class="settings-nav-heading">{group.heading}</h3>
                      <For each={group.pages}>
                        {(p) => (
                          <button
                            class={["settings-nav-item", { active: page() === p.id }]}
                            aria-current={page() === p.id ? "page" : undefined}
                            onClick={() => setPage(p.id)}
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
              </>
            }
          >
            <For each={results()} fallback={<p class="muted small settings-no-result">No setting matches.</p>}>
              {(entry) => (
                <button class="settings-nav-item settings-result" onClick={() => show(entry)}>
                  <span>{entry.title}</span>
                  <span class="muted small">{pageLabel(entry.page)}</span>
                </button>
              )}
            </For>
          </Show>
        </div>
      </nav>

      <main class="settings-content">
        <div class="settings-content-inner" ref={content}>
          <Show when={page()} keyed>
            {(id) => (
              <section class="settings-page">
                <h2>{pageLabel(id)}</h2>
                {body[id]()}
              </section>
            )}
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
