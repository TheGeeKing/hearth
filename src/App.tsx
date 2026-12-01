import { createSignal, Match, onCleanup, onMount, Switch } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import Login from "./Login";
import { logout, restoreSession, type UserInfo } from "./lib/api";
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
          <main class="container">
            <h1>Signed in</h1>
            <p>
              <code>{user().user_id}</code>
            </p>
            <p class="muted">
              Device <code>{user().device_id}</code> on <code>{user().homeserver}</code>
            </p>
            <p class="muted">Rooms and messages come in step 2.</p>
            <button onClick={signOut}>Sign out</button>
          </main>
        )}
      </Match>
    </Switch>
  );
}

export default App;
