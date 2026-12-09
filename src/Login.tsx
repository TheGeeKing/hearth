import { createSignal, Show } from "solid-js";
import {
  checkHomeserver,
  loginOAuth,
  loginPassword,
  type HomeserverInfo,
  type UserInfo,
} from "./lib/api";

export default function Login(props: {
  onSignedIn: (user: UserInfo) => void;
  notice?: string;
  /** Set when adding an account to an existing session: shows a way back. */
  onCancel?: () => void;
}) {
  const [server, setServer] = createSignal("matrix.org");
  const [info, setInfo] = createSignal<HomeserverInfo | null>(null);
  const [usePassword, setUsePassword] = createSignal(false);
  const [username, setUsername] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal("");

  async function run<T>(label: string, task: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError("");
    try {
      return await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function check() {
    setInfo(null);
    const result = await run("Checking server…", () => checkHomeserver(server()));
    if (!result) return;
    setInfo(result);
    // Servers without OAuth only offer the password form.
    setUsePassword(!result.supports_oauth);
  }

  async function signInBrowser() {
    const user = await run("Waiting for the browser…", () => loginOAuth(server()));
    if (user) props.onSignedIn(user);
  }

  async function signInPassword() {
    const user = await run("Signing in…", () =>
      loginPassword(server(), username(), password()),
    );
    setPassword("");
    if (user) props.onSignedIn(user);
  }

  const hasPassword = () => info()?.login_flows.includes("password") ?? false;

  return (
    <main class="container">
      <h1>Hearth</h1>
      <p class="muted tagline">A warm place to gather on Matrix.</p>
      <Show when={props.onCancel}>
        <button class="link" onClick={() => props.onCancel?.()} disabled={!!busy()}>
          ← Back to your account
        </button>
      </Show>
      <Show when={props.notice}>
        <p class="notice">{props.notice}</p>
      </Show>

      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <input
          value={server()}
          onInput={(e) => {
            setServer(e.currentTarget.value);
            setInfo(null);
          }}
          placeholder="Homeserver, e.g. matrix.org"
          disabled={!!busy()}
        />
        <button type="submit" disabled={!!busy()}>
          Continue
        </button>
      </form>

      <Show when={info()}>
        {(i) => (
          <section class="stack">
            <p class="muted">
              Server: <code>{i().homeserver}</code>
            </p>

            <Show when={i().supports_oauth && !usePassword()}>
              <button onClick={signInBrowser} disabled={!!busy()}>
                Sign in with your browser
              </button>
              <Show when={hasPassword()}>
                <button class="link" onClick={() => setUsePassword(true)} disabled={!!busy()}>
                  Use a password instead
                </button>
              </Show>
            </Show>

            <Show when={usePassword()}>
              <Show
                when={hasPassword()}
                fallback={<p class="error">This server does not accept password login.</p>}
              >
                <form
                  class="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    signInPassword();
                  }}
                >
                  <input
                    value={username()}
                    onInput={(e) => setUsername(e.currentTarget.value)}
                    placeholder="Username"
                    autocomplete="username"
                    disabled={!!busy()}
                  />
                  <input
                    type="password"
                    value={password()}
                    onInput={(e) => setPassword(e.currentTarget.value)}
                    placeholder="Password"
                    autocomplete="current-password"
                    disabled={!!busy()}
                  />
                  <button type="submit" disabled={!!busy() || !username() || !password()}>
                    Sign in
                  </button>
                </form>
              </Show>
              <Show when={i().supports_oauth}>
                <button class="link" onClick={() => setUsePassword(false)} disabled={!!busy()}>
                  Sign in with your browser instead
                </button>
              </Show>
            </Show>
          </section>
        )}
      </Show>

      <Show when={busy()}>
        <p class="muted">{busy()}</p>
      </Show>
      <Show when={error()}>
        <p class="error">{error()}</p>
      </Show>
    </main>
  );
}
