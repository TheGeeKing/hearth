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

  const button = (host: HTMLElement, text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(text)) ?? null;

  it("an expired session opens a pop-up and deletes nothing until it is answered", async () => {
    const restores = [user("amy"), null];
    backend({ restore_session: () => restores.shift() });
    const host = mount(() => <App />);
    await settle();
    fire("session-expired", "acc-amy");
    await settle();
    expect($(host, "[role=dialog]")!.textContent).toContain("Your session has ended");
    expect($(host, "#chat")).not.toBeNull();
    expect(callsTo("logout")).toHaveLength(0);
    await click(button(host, "Sign in again"));
    expect(callsTo("logout")).toHaveLength(1);
    expect($(host, "#login")).not.toBeNull();
    expect($(host, "[role=dialog]")).toBeNull();
  });

  it("the pop-up put off leaves a reminder that opens it again", async () => {
    backend({ restore_session: user("amy") });
    const host = mount(() => <App />);
    await settle();
    fire("session-expired", "acc-amy");
    await settle();
    await click(button(host, "Not now"));
    // Every request that fails reports it again.
    fire("session-expired", "acc-amy");
    await settle();
    expect($(host, "[role=dialog]")).toBeNull();
    await click(button(host, "Your session has ended"));
    expect($(host, "[role=dialog]")).not.toBeNull();
    expect(callsTo("logout")).toHaveLength(0);
  });

  it("the end of another account's session raises a notice but keeps this one open", async () => {
    backend({ restore_session: user("amy") });
    const host = mount(() => <App />);
    await settle();
    fire("account-expired", "@old:hs.org");
    await settle();
    expect(host.textContent).toContain("The session of @old:hs.org has ended. Switch to it to sign in again.");
    expect($(host, "#chat")).not.toBeNull();
    expect($(host, "[role=dialog]")).toBeNull();
  });

  it("listens for those backend events", async () => {
    backend({ restore_session: null });
    mount(() => <App />);
    await settle();
    expect(listenerCount("session-expired")).toBe(1);
    expect(listenerCount("account-expired")).toBe(1);
    expect(listenerCount("account-unread")).toBe(1);
  });

  it("stops listening when the app is torn down", async () => {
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
