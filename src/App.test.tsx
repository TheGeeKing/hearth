import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { clearDrafts, loadDraft } from "./lib/drafts";
import { backend, callsTo, deferred, fire, listenerCount } from "./test/backend";
import { $, click, mount, settle, type, unmountAll } from "./test/mount";

// The screens are other files' business: stand-ins that expose what App hands them.
vi.mock("./Chat", () => ({
  default: (props: { user: { user_id: string }; onSignOut: () => void; onAddAccount?: () => void; onSwitchAccount?: (id: string) => void }) => (
    <div id="chat">
      chat for {props.user.user_id}
      <button id="signout" onClick={props.onSignOut}>
        sign out
      </button>
      <button id="add" onClick={props.onAddAccount}>
        add
      </button>
      <button id="to-bob" onClick={() => props.onSwitchAccount?.("acc-bob")}>
        to bob
      </button>
    </div>
  ),
}));
vi.mock("./Login", () => ({
  default: (props: { notice?: string; onSignedIn: (u: unknown) => void }) => (
    <div id="login">
      login{props.notice ? `: ${props.notice}` : ""}
      <button id="as-bob" onClick={() => props.onSignedIn(user("bob"))}>
        as bob
      </button>
    </div>
  ),
}));
vi.mock("./UpdateBanner", () => ({ default: () => <div id="update-banner" /> }));

const user = (id: string) => ({ account_id: `acc-${id}`, user_id: `@${id}:hs.org`, device_id: "D", homeserver: "hs.org", session_ended: false });

/** What the Rust side saved, by account and kind. */
const files = new Map<string, string>();

beforeEach(() => {
  for (const id of ["amy", "bob"]) clearDrafts(`@${id}:hs.org`);
  localStorage.clear();
  files.clear();
  backend({
    load_private_data: ({ accountId, kind }: any) => files.get(`${accountId} ${kind}`) ?? null,
    save_private_data: ({ accountId, kind, value }: any) => void files.set(`${accountId} ${kind}`, value),
    logout: undefined,
    check_homeserver: { homeserver: "https://hs.org", login_flows: ["password"], supports_oauth: false },
  });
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

  it("an expired session opens a pop-up; deleting the data needs a confirmation", async () => {
    const restores = [user("amy"), null];
    backend({ restore_session: () => restores.shift() });
    localStorage.setItem("last-rooms:@amy:hs.org", "{}");
    files.set("acc-amy drafts", JSON.stringify({ "!r:hs.org": "hello" }));
    const host = mount(() => <App />);
    await settle();
    expect(loadDraft("!r:hs.org")).toBe("hello");
    fire("session-expired", "acc-amy");
    await settle();
    expect($(host, "[role=dialog]")!.textContent).toContain("Your session has ended");
    expect($(host, "#chat")).not.toBeNull();
    await click(button(host, "Delete data"));
    await click(button(host, "Back"));
    await click(button(host, "Delete data"));
    expect(callsTo("logout")).toHaveLength(0);
    expect(loadDraft("!r:hs.org")).toBe("hello");
    expect(localStorage.getItem("last-rooms:@amy:hs.org")).not.toBeNull();
    await click(button(host, "Delete and sign out"));
    expect(callsTo("logout")).toHaveLength(1);
    expect($(host, "#login")).not.toBeNull();
    expect($(host, "[role=dialog]")).toBeNull();
    expect(localStorage.getItem("last-rooms:@amy:hs.org")).toBeNull();
    expect(loadDraft("!r:hs.org")).toBe("");
  });

  it("signing in again keeps the data and opens a fresh chat", async () => {
    backend({ restore_session: user("amy"), sign_in_again_password: user("amy") });
    files.set("acc-amy drafts", JSON.stringify({ "!r:hs.org": "hello" }));
    const host = mount(() => <App />);
    await settle();
    const before = $(host, "#chat");
    fire("session-expired", "acc-amy");
    await settle();
    await type($(host, "input[type=password]"), "secret");
    await click(button(host, "Sign in again"));
    expect(callsTo("sign_in_again_password")).toEqual([{ accountId: "acc-amy", password: "secret" }]);
    expect($(host, "[role=dialog]")).toBeNull();
    expect($(host, "#chat")).not.toBeNull();
    expect($(host, "#chat")).not.toBe(before);
    expect(callsTo("logout")).toHaveLength(0);
    expect(loadDraft("!r:hs.org")).toBe("hello");
    // A session that ends again is announced again.
    fire("session-expired", "acc-amy");
    await settle();
    expect($(host, "[role=dialog]")).not.toBeNull();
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

  it("an account whose session ended in the background shows the pop-up when it comes on screen", async () => {
    backend({ restore_session: user("amy"), switch_account: { ...user("bob"), session_ended: true } });
    const host = mount(() => <App />);
    await settle();
    await click($(host, "#to-bob"));
    await settle();
    expect($(host, "#chat")!.textContent).toContain("@bob:hs.org");
    expect($(host, "[role=dialog]")!.textContent).toContain("@bob:hs.org");
  });

  it("a sign-in that ends after the user went to another account leaves that one on screen", async () => {
    const d = deferred<unknown>();
    backend({ restore_session: user("amy"), switch_account: user("bob"), sign_in_again_password: () => d.promise });
    const host = mount(() => <App />);
    await settle();
    fire("session-expired", "acc-amy");
    await settle();
    await type($(host, "input[type=password]"), "secret");
    await click(button(host, "Sign in again"));
    await click($(host, "#to-bob"));
    await settle();
    d.resolve(null);
    await settle();
    expect($(host, "#chat")!.textContent).toContain("@bob:hs.org");
    expect($(host, "[role=dialog]")).toBeNull();
    // Back on the first account, nothing is wrong any more.
    backend({ switch_account: user("amy") });
    await click($(host, "#to-bob"));
    await settle();
    expect($(host, "#chat")!.textContent).toContain("@amy:hs.org");
    expect($(host, "[role=dialog]")).toBeNull();
  });

  it("a sign-in reply that comes during a sign-out leaves the screen alone until it is done", async () => {
    const [signIn, out] = [deferred<unknown>(), deferred<unknown>()];
    const restores = [user("amy"), null];
    backend({
      restore_session: () => restores.shift(),
      logout: () => out.promise,
      sign_in_again_password: () => signIn.promise,
    });
    const host = mount(() => <App />);
    await settle();
    const chat = $(host, "#chat");
    fire("session-expired", "acc-amy");
    await settle();
    await type($(host, "input[type=password]"), "secret");
    await click(button(host, "Sign in again"));
    await click($(host, "#signout"));
    signIn.resolve(user("amy"));
    await settle();
    // Not a fresh chat: the one that is going away.
    expect($(host, "#chat")).toBe(chat);
    out.resolve(undefined);
    await settle();
    expect($(host, "#chat")).toBeNull();
    expect($(host, "#login")).not.toBeNull();
  });

  it("a sign-in reply that comes just after a sign-out does not bring the account back either", async () => {
    const [signIn, next] = [deferred<unknown>(), deferred<unknown>()];
    const restores = [user("amy"), next.promise];
    backend({ restore_session: () => restores.shift(), sign_in_again_password: () => signIn.promise });
    const host = mount(() => <App />);
    await settle();
    const chat = $(host, "#chat");
    fire("session-expired", "acc-amy");
    await settle();
    await type($(host, "input[type=password]"), "secret");
    await click(button(host, "Sign in again"));
    await click($(host, "#signout"));
    expect(callsTo("logout")).toHaveLength(1);
    signIn.resolve(user("amy"));
    await settle();
    expect($(host, "#chat")).toBe(chat);
    next.resolve(user("bob"));
    await settle();
    expect($(host, "#chat")!.textContent).toContain("@bob:hs.org");
  });

  it("a sign-in reply that comes during a switch does not cancel the switch", async () => {
    const [signIn, change] = [deferred<unknown>(), deferred<unknown>()];
    backend({
      restore_session: user("amy"),
      switch_account: () => change.promise,
      sign_in_again_password: () => signIn.promise,
    });
    const host = mount(() => <App />);
    await settle();
    fire("session-expired", "acc-amy");
    await settle();
    await type($(host, "input[type=password]"), "secret");
    await click(button(host, "Sign in again"));
    await click($(host, "#to-bob"));
    signIn.resolve(user("amy"));
    await settle();
    expect($(host, "#chat")).toBeNull();
    change.resolve(user("bob"));
    await settle();
    expect($(host, "#chat")!.textContent).toContain("@bob:hs.org");
    expect($(host, "[role=dialog]")).toBeNull();
  });

  it("a sign-in reply that comes during a sign-out does not bring the account back", async () => {
    const [signIn, out] = [deferred<unknown>(), deferred<unknown>()];
    const restores = [user("amy"), null];
    const reads = deferred<unknown>();
    backend({
      restore_session: () => restores.shift(),
      logout: () => out.promise,
      sign_in_again_password: () => signIn.promise,
    });
    const host = mount(() => <App />);
    await settle();
    fire("session-expired", "acc-amy");
    await settle();
    await type($(host, "input[type=password]"), "secret");
    await click(button(host, "Sign in again"));
    await click($(host, "#signout"));
    clearDrafts("@amy:hs.org");
    backend({ load_private_data: () => reads.promise });
    signIn.resolve(user("amy"));
    await settle();
    out.resolve(undefined);
    await settle();
    expect($(host, "#login")).not.toBeNull();
    reads.resolve(null);
    await settle();
    expect($(host, "#login")).not.toBeNull();
    expect($(host, "#chat")).toBeNull();
  });

  it("the previous account is gone while a new one's data is read", async () => {
    const d = deferred<unknown>();
    backend({
      restore_session: user("amy"),
      load_private_data: ({ accountId }: any) => (accountId === "acc-bob" ? d.promise : null),
    });
    const host = mount(() => <App />);
    await settle();
    await click($(host, "#add"));
    await click($(host, "#as-bob"));
    await settle();
    expect($(host, "#chat")).toBeNull();
    expect($(host, "#login")).toBeNull();
    expect(host.textContent).toContain("Loading…");
    d.resolve(null);
    await settle();
    expect($(host, "#chat")!.textContent).toContain("@bob:hs.org");
  });

  it("opens the chat even when the saved drafts can't be read", async () => {
    backend({
      restore_session: user("amy"),
      load_private_data: () => {
        throw "keyring locked";
      },
    });
    const host = mount(() => <App />);
    await settle();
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
