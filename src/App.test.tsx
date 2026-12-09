import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { backend, callsTo, deferred, fire, listenerCount } from "./test/backend";
import { $, click, mount, settle, unmountAll } from "./test/mount";

// The screens are other files' business: stand-ins that expose what App hands them.
vi.mock("./Chat", () => ({
  default: (props: { user: { user_id: string }; onSignOut: () => void; onAddAccount?: () => void }) => (
    <div id="chat">
      chat for {props.user.user_id}
      <button id="signout" onClick={props.onSignOut}>
        sign out
      </button>
    </div>
  ),
}));
vi.mock("./Login", () => ({
  default: (props: { notice?: string }) => <div id="login">login{props.notice ? `: ${props.notice}` : ""}</div>,
}));
vi.mock("./UpdateBanner", () => ({ default: () => <div id="update-banner" /> }));

const user = (id: string) => ({ account_id: `acc-${id}`, user_id: `@${id}:hs.org`, device_id: "D", homeserver: "hs.org" });

beforeEach(() => {
  backend({ logout: undefined });
});

describe("App", () => {
  it("shows Loading while the saved session is restored", async () => {
    const d = deferred<unknown>();
    backend({ restore_session: () => d.promise });
    const host = mount(() => <App />);
    await settle();
    expect(host.textContent).toContain("Loading…");
    d.resolve(user("amy"));
    await settle();
    expect($(host, "#chat")!.textContent).toContain("chat for @amy:hs.org");
    expect(host.textContent).not.toContain("Loading…");
  });

  it("goes to the login screen when there is no saved session", async () => {
    backend({ restore_session: null });
    const host = mount(() => <App />);
    await settle();
    expect($(host, "#login")).not.toBeNull();
    expect($(host, "#chat")).toBeNull();
  });

  it("goes to the login screen, with the reason, when restoring fails", async () => {
    backend({
      restore_session: () => {
        throw "keyring locked";
      },
    });
    const host = mount(() => <App />);
    await settle();
    expect($(host, "#login")!.textContent).toContain("Could not restore your session: keyring locked");
  });

  it("signing out falls back to another account when there is one", async () => {
    const restores = [user("amy"), user("bob")];
    backend({ restore_session: () => restores.shift() });
    const host = mount(() => <App />);
    await settle();
    await click($(host, "#signout"));
    expect(callsTo("logout")).toHaveLength(1);
    expect($(host, "#chat")!.textContent).toContain("@bob:hs.org");
  });

  it("signing out of the last account shows the login screen", async () => {
    const restores = [user("amy"), null];
    backend({ restore_session: () => restores.shift() });
    const host = mount(() => <App />);
    await settle();
    await click($(host, "#signout"));
    expect($(host, "#login")).not.toBeNull();
  });

  it("an expired session signs out, then moves to the next account with a notice", async () => {
    const restores = [user("amy"), user("bob")];
    backend({ restore_session: () => restores.shift() });
    const host = mount(() => <App />);
    await settle();
    fire("session-expired", null);
    await settle();
    expect(callsTo("logout")).toHaveLength(1);
    expect($(host, "#chat")!.textContent).toContain("@bob:hs.org");
    expect(host.textContent).toContain("Your session has ended. Please sign in again.");
  });

  it("an expired session with no other account shows login with the reason", async () => {
    const restores = [user("amy"), null];
    backend({ restore_session: () => restores.shift() });
    const host = mount(() => <App />);
    await settle();
    fire("session-expired", null);
    await settle();
    expect($(host, "#login")!.textContent).toContain("Your session has ended. Please sign in again.");
  });

  it("another account being signed out raises a notice but keeps this one open", async () => {
    backend({ restore_session: user("amy") });
    const host = mount(() => <App />);
    await settle();
    fire("account-expired", "@old:hs.org");
    await settle();
    expect(host.textContent).toContain("@old:hs.org was signed out: its session has ended.");
    expect($(host, "#chat")).not.toBeNull();
  });

  it("listens for those backend events", async () => {
    backend({ restore_session: null });
    mount(() => <App />);
    await settle();
    expect(listenerCount("session-expired")).toBe(1);
    expect(listenerCount("account-expired")).toBe(1);
    expect(listenerCount("account-unread")).toBe(1);
  });

  // Solid 1 loses the owner after the first `await` in onMount, so these
  // cleanups never run. Enabled by the Solid 2 migration, which fixes it.
  it.skip("stops listening when the app is torn down", async () => {
    backend({ restore_session: null });
    mount(() => <App />);
    await settle();
    unmountAll();
    await settle();
    expect(listenerCount("session-expired")).toBe(0);
    expect(listenerCount("account-expired")).toBe(0);
    expect(listenerCount("account-unread")).toBe(0);
  });
});
