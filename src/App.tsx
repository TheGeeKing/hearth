import { createSignal, Match, Show, Switch, untrack } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import Chat from "./Chat";
import Login from "./Login";
import UpdateBanner from "./UpdateBanner";
import { logout, restoreSession, switchAccount, type UserInfo } from "./lib/api";
import { checkForUpdate } from "./lib/updater";
import { onSettledAsync } from "./lib/lifecycle";
import { listenKnocks } from "./lib/knocks";
import { startOpenRequests } from "./lib/openRequest";
import { clearAccountUnread, listenAccountUnread } from "./lib/accounts";
import { clearDrafts, setDraftOwner } from "./lib/drafts";
import { clearFavouriteGifs, setFavouriteGifsOwner } from "./lib/favouriteGifs";
// Bundled colour emoji, so emoji the OS font lacks still render.
import "@fontsource/noto-color-emoji/emoji.css";
import "./App.css";

type Screen =
  | { kind: "loading" }
  | { kind: "signed-out"; notice?: string }
  | { kind: "signed-in"; user: UserInfo };

function App() {
  const [screen, setScreen] = createSignal<Screen>({ kind: "loading" });
  // Signing in to another account while keeping the current one open.
  const [adding, setAdding] = createSignal(false);
  // A problem worth showing while the app stays signed in.
  const [notice, setNotice] = createSignal("");
  // Narrowed accessors so <Match> can hand typed values to its children.
  const signedOut = () => {
    const s = screen();
    return s.kind === "signed-out" ? s : undefined;
  };
  const signedInUser = () => {
    const s = screen();
    return s.kind === "signed-in" ? s.user : undefined;
  };

  /** Delete what this webview kept for an account that is signed out. */
  function forget(userId: string) {
    clearDrafts(userId);
    clearFavouriteGifs(userId);
  }

  onSettledAsync(async (cleanup) => {
    const unlisten = await listen("session-expired", async () => {
      // Drop the dead account (so it can be added again), then fall back to another one.
      const ended = "Your session has ended. Please sign in again.";
      setAdding(false);
      const gone = signedInUser()?.user_id;
      await logout().catch(() => {});
      if (gone) forget(gone);
      const next = await restoreSession().catch(() => null);
      if (next) {
        setScreen({ kind: "signed-in", user: next });
        setNotice(ended);
      } else {
        setScreen({ kind: "signed-out", notice: ended });
      }
    });
    cleanup(unlisten);

    const unlistenUnread = await listenAccountUnread();
    cleanup(unlistenUnread);
    const unlistenExpired = await listen<string | null>("account-expired", (e) => {
      if (e.payload) forget(e.payload);
      setNotice(`${e.payload ?? "An account"} was signed out: its session has ended.`);
    });
    cleanup(unlistenExpired);

    cleanup(await listenKnocks());

    // A click on a desktop notification, also one made before the app was ready.
    cleanup(
      startOpenRequests({
        activeAccount: () => signedInUser()?.account_id ?? null,
        switchTo,
      }),
    );

    // Release builds only: the dev server has no signed update feed.
    if (import.meta.env.PROD) {
      void checkForUpdate(true);
      const timer = setInterval(() => void checkForUpdate(true), 6 * 60 * 60 * 1000);
      cleanup(() => clearInterval(timer));
    }

    try {
      const user = await restoreSession();
      setScreen(user ? { kind: "signed-in", user } : { kind: "signed-out" });
    } catch (e) {
      setScreen({ kind: "signed-out", notice: `Could not restore your session: ${e}` });
    }
  });

  /** Sign out of the current account; another signed-in account takes over. */
  async function signOut() {
    const gone = signedInUser()?.user_id;
    try {
      await logout();
      if (gone) forget(gone);
      const next = await restoreSession();
      setScreen(next ? { kind: "signed-in", user: next } : { kind: "signed-out" });
    } catch (e) {
      setScreen({ kind: "signed-out", notice: `Sign-out problem: ${e}` });
    }
  }

  /** Resolves to whether the account is now on screen. */
  async function switchTo(accountId: string): Promise<boolean> {
    setNotice("");
    setScreen({ kind: "loading" });
    try {
      const user = await switchAccount(accountId);
      clearAccountUnread(user.account_id);
      setScreen({ kind: "signed-in", user });
      return true;
    } catch (e) {
      // The previous account stays the saved one: reopen it.
      const back = await restoreSession().catch(() => null);
      setScreen(back ? { kind: "signed-in", user: back } : { kind: "signed-out" });
      setNotice(`Could not switch account: ${e}`);
      return false;
    }
  }

  return (
    <>
    <UpdateBanner />
    <Switch>
      <Match when={screen().kind === "loading"}>
        <main class="container">
          <p class="muted">Loading…</p>
        </main>
      </Match>
      <Match when={signedOut()}>
        {(s) => <Login notice={s().notice} onSignedIn={(user) => setScreen({ kind: "signed-in", user })} />}
      </Match>
      <Match when={signedInUser()}>
        {(user) => (
          // Keyed by account: switching starts a fresh Chat with no leftover state.
          <Show when={user().account_id} keyed>
            {(_accountId) => {
              // Before Chat: its message box loads a draft right away.
              setDraftOwner(untrack(() => user().user_id));
              setFavouriteGifsOwner(untrack(() => user().user_id));
              return (
                <Chat
                  user={user()}
                  onSignOut={signOut}
                  onSwitchAccount={switchTo}
                  onAddAccount={() => setAdding(true)}
                />
              );
            }}
          </Show>
        )}
      </Match>
    </Switch>
    <Show when={adding()}>
      <div class="login-overlay">
        <Login
          onCancel={() => setAdding(false)}
          onSignedIn={(user) => {
            setAdding(false);
            setNotice("");
            setScreen({ kind: "signed-in", user });
          }}
        />
      </div>
    </Show>
    <Show when={notice()}>
      <p class="notice app-notice" onClick={() => setNotice("")} title="Dismiss">
        {notice()}
      </p>
    </Show>
    </>
  );
}

export default App;
