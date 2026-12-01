import { createSignal, Match, onCleanup, onMount, Switch } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import Chat from "./Chat";
import Login from "./Login";
import UpdateBanner from "./UpdateBanner";
import { logout, restoreSession, type UserInfo } from "./lib/api";
import { checkForUpdate } from "./lib/updater";
// Bundled colour emoji, so emoji the OS font lacks still render.
import "@fontsource/noto-color-emoji/emoji.css";
import "./App.css";

type Screen =
  | { kind: "loading" }
  | { kind: "signed-out"; notice?: string }
  | { kind: "signed-in"; user: UserInfo };

function App() {
  const [screen, setScreen] = createSignal<Screen>({ kind: "loading" });
  // Narrowed accessors so <Match> can hand typed values to its children.
  const signedOut = () => {
    const s = screen();
    return s.kind === "signed-out" ? s : undefined;
  };
  const signedInUser = () => {
    const s = screen();
    return s.kind === "signed-in" ? s.user : undefined;
  };

  onMount(async () => {
    const unlisten = await listen("session-expired", () =>
      setScreen({ kind: "signed-out", notice: "Your session has ended. Please sign in again." }),
    );
    onCleanup(unlisten);

    // Release builds only: the dev server has no signed update feed.
    if (import.meta.env.PROD) {
      void checkForUpdate(true);
      const timer = setInterval(() => void checkForUpdate(true), 6 * 60 * 60 * 1000);
      onCleanup(() => clearInterval(timer));
    }

    try {
      const user = await restoreSession();
      setScreen(user ? { kind: "signed-in", user } : { kind: "signed-out" });
    } catch (e) {
      setScreen({ kind: "signed-out", notice: `Could not restore your session: ${e}` });
    }
  });

  async function signOut() {
    try {
      await logout();
      setScreen({ kind: "signed-out" });
    } catch (e) {
      setScreen({ kind: "signed-out", notice: `Sign-out problem: ${e}` });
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
        {(user) => <Chat user={user()} onSignOut={signOut} />}
      </Match>
    </Switch>
    </>
  );
}

export default App;
