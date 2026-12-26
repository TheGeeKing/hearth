import { createSignal, flush, Match, Show, Switch, untrack } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import Chat from "./Chat";
import Login from "./Login";
import SessionEnded from "./SessionEnded";
import UpdateBanner from "./UpdateBanner";
import { logout, restoreSession, switchAccount, type UserInfo } from "./lib/api";
import { checkForUpdate } from "./lib/updater";
import { onSettledAsync } from "./lib/lifecycle";
import { listenKnocks } from "./lib/knocks";
import { startOpenRequests } from "./lib/openRequest";
import { clearAccountUnread, listenAccountUnread } from "./lib/accounts";
import { clearDrafts, openDrafts, setDraftOwner } from "./lib/drafts";
import { clearLastRooms } from "./lib/lastRooms";
import { clearFavouriteGifs, openFavouriteGifs, setFavouriteGifsOwner } from "./lib/favouriteGifs";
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
  // The account whose session the server ended, and whether its pop-up was put off.
  const [ended, setEnded] = createSignal<{ accountId: string; later: boolean } | null>(null);
  /** The account on screen, if its session has ended. */
  const endedHere = () => {
    const user = signedInUser();
    return user && ended()?.accountId === user.account_id ? user : undefined;
  };
  // Narrowed accessors so <Match> can hand typed values to its children.
  const signedOut = () => {
    const s = screen();
    return s.kind === "signed-out" ? s : undefined;
  };
  const signedInUser = () => {
    const s = screen();
    return s.kind === "signed-in" ? s.user : undefined;
  };

  /** Counts the changes of account, so that one overtaken by another gives up. */
  let turn = 0;
  /** The account on screen is being signed out: its chat stays until the next screen. */
  let signingOut = false;

  /**
   * Open the chat of an account, once what it needs from the start is read. The
   * chat of the previous one goes first: its buttons would act on this one.
   * Resolves to whether the account is now on screen.
   */
  async function show(user: UserInfo): Promise<boolean> {
    const mine = ++turn;
    setScreen({ kind: "loading" });
    if (user.session_ended) sessionEnded(user.account_id);
    flush();
    // Whatever happens to those, the chat opens.
    await Promise.allSettled([openDrafts(user), openFavouriteGifs(user)]);
    if (mine !== turn) return false;
    setScreen({ kind: "signed-in", user });
    return true;
  }

  /** Every request that fails reports it again, which must not reopen a pop-up that was put off. */
  const sessionEnded = (accountId: string) =>
    setEnded((now) => (now?.accountId === accountId ? now : { accountId, later: false }));

  /** Delete what this webview kept for an account that is signed out. */
  function forget(userId: string) {
    clearDrafts(userId);
    clearFavouriteGifs(userId);
    clearLastRooms(userId);
  }

  onSettledAsync(async (cleanup) => {
    // Nothing is deleted here: that waits for an answer in the pop-up.
    const unlisten = await listen<string>("session-expired", (e) => void sessionEnded(e.payload));
    cleanup(unlisten);

    const unlistenUnread = await listenAccountUnread();
    cleanup(unlistenUnread);
    const unlistenExpired = await listen<string | null>("account-expired", (e) => {
      setNotice(`The session of ${e.payload ?? "another account"} has ended. Switch to it to sign in again.`);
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
      if (user) await show(user);
      else setScreen({ kind: "signed-out" });
    } catch (e) {
      setScreen({ kind: "signed-out", notice: `Could not restore your session: ${e}` });
    }
  });

  /**
   * An account has a working session again: open its chat afresh, unless the user went
   * to another account meanwhile (no `user`).
   */
  function signedInAgain(accountId: string, user: UserInfo | null) {
    setEnded((now) => (now?.accountId === accountId ? null : now));
    // The reply is late while another account is on its way, or this one on its way out.
    if (user && !signingOut && signedInUser()?.account_id === accountId) void show(user);
  }

  function showSignedOut(notice?: string) {
    turn++;
    setScreen({ kind: "signed-out", notice });
  }

  /** Sign out of the current account; another signed-in account takes over. */
  async function signOut() {
    const gone = signedInUser()?.user_id;
    turn++;
    signingOut = true;
    try {
      await logout();
      if (gone) forget(gone);
      const next = await restoreSession();
      if (next) await show(next);
      else showSignedOut();
    } catch (e) {
      showSignedOut(`Sign-out problem: ${e}`);
    } finally {
      signingOut = false;
    }
  }

  /** Resolves to whether the account is now on screen. */
  async function switchTo(accountId: string): Promise<boolean> {
    const mine = ++turn;
    setNotice("");
    setScreen({ kind: "loading" });
    try {
      const user = await switchAccount(accountId);
      clearAccountUnread(user.account_id);
      return mine === turn && (await show(user));
    } catch (e) {
      if (mine !== turn) return false;
      // The previous account stays the saved one: reopen it.
      const back = await restoreSession().catch(() => null);
      if (back) await show(back);
      else setScreen({ kind: "signed-out" });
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
        {(s) => <Login notice={s().notice} onSignedIn={(user) => void show(user)} />}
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
            void show(user);
          }}
        />
      </div>
    </Show>
    <Show when={endedHere()}>
      {(user) => (
        <Show
          when={!ended()?.later}
          fallback={
            <button
              class="notice app-notice"
              onClick={() => setEnded({ accountId: user().account_id, later: false })}
            >
              Your session has ended: no new messages. Sign in again
            </button>
          }
        >
          <SessionEnded
            user={user()}
            onSignedIn={signedInAgain.bind(null, untrack(() => user().account_id))}
            onDelete={signOut}
            onLater={() => setEnded({ accountId: user().account_id, later: true })}
          />
        </Show>
      )}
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
