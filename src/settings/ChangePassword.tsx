// Changing the account's password. What is typed here goes to the homeserver
// only, and the form forgets it as soon as it has an answer.
import { createSignal, Show } from "solid-js";
import { changePassword } from "../lib/api";
import { Toggle, useAction } from "../ui";

export default function ChangePassword() {
  const [open, setOpen] = createSignal(false);
  const [current, setCurrent] = createSignal("");
  const [next, setNext] = createSignal("");
  const [again, setAgain] = createSignal("");
  const [signOutOthers, setSignOutOthers] = createSignal(false);
  const [done, setDone] = createSignal("");
  const { busy, error, setError, run } = useAction();

  function forget() {
    setCurrent("");
    setNext("");
    setAgain("");
  }

  function close() {
    forget();
    setError("");
    setSignOutOthers(false);
    setOpen(false);
  }

  async function submit() {
    if (next() !== again()) {
      setError("The two new passwords are not the same.");
      return;
    }
    const others = signOutOthers();
    const changed = await run(async () => {
      await changePassword(current(), next(), others);
      return true;
    });
    forget();
    if (!changed) return;
    close();
    setDone(
      others
        ? "Password changed. Your other sessions were signed out."
        : "Password changed. Your other sessions are still signed in.",
    );
  }

  const field = (label: string, complete: string, value: () => string, set: (v: string) => void) => (
    <label class="profile-field">
      <span class="profile-label">{label}</span>
      <input
        type="password"
        autocomplete={complete}
        value={value()}
        disabled={busy()}
        onInput={(e) => set(e.currentTarget.value)}
      />
    </label>
  );

  return (
    <>
      <h3 class="settings-subheading">Password</h3>
      <Show
        when={open()}
        fallback={
          <>
            <button
              type="button"
              onClick={() => {
                setDone("");
                setOpen(true);
              }}
            >
              Change password
            </button>
            <p class="muted small" role="status">
              {done()}
            </p>
          </>
        }
      >
        <form
          class="password-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {field("Current password", "current-password", current, setCurrent)}
          {field("New password", "new-password", next, setNext)}
          {field("New password, again", "new-password", again, setAgain)}
          <Toggle
            title="Sign out my other sessions"
            description="Off: every other device stays signed in. Turn it on if someone else may know your password. Those devices then lose their encrypted messages unless your keys are backed up. This device stays signed in either way, with its keys."
            checked={signOutOthers()}
            onChange={setSignOutOthers}
          />
          <Show when={error()}>
            <p class="error small" role="alert">
              {error()}
            </p>
          </Show>
          <div class="settings-row">
            <button type="submit" class="primary" disabled={busy() || !current() || !next() || !again()}>
              {busy() ? "Changing…" : "Change password"}
            </button>
            <button type="button" class="link" disabled={busy()} onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      </Show>
    </>
  );
}
