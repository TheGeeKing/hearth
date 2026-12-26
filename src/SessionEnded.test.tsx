import { beforeEach, describe, expect, it, vi } from "vitest";
import SessionEnded, { MAX_ATTEMPTS } from "./SessionEnded";
import { backend, callsTo, deferred } from "./test/backend";
import { $, click, mount, settle, type } from "./test/mount";

const user = { account_id: "a1", user_id: "@amy:hs.org", device_id: "D", homeserver: "https://hs.org", session_ended: false };
const server = (login_flows: string[], supports_oauth: boolean) => ({ homeserver: "https://hs.org", login_flows, supports_oauth });
const button = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(text)) ?? null;

const onSignedIn = vi.fn();
const onDelete = vi.fn(async () => {});
const onLater = vi.fn();
async function open() {
  const host = mount(() => <SessionEnded user={user} onSignedIn={onSignedIn} onDelete={onDelete} onLater={onLater} />);
  await settle();
  return host;
}
async function tryPassword(host: HTMLElement, password: string) {
  await type($(host, "input[type=password]"), password);
  await click(button(host, "Sign in again"));
  await settle();
}
const refuse = () => {
  throw "Wrong password.";
};

beforeEach(() => {
  vi.clearAllMocks();
  backend({ check_homeserver: server(["password"], false) });
});

describe("the pop-up of an ended session", () => {
  it("signs in with a password", async () => {
    backend({ sign_in_again_password: user });
    const host = await open();
    expect(callsTo("check_homeserver")).toEqual([{ server: "https://hs.org" }]);
    await tryPassword(host, "secret");
    expect(onSignedIn).toHaveBeenCalledWith(user);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("signs in through the browser when the server does", async () => {
    backend({ check_homeserver: server([], true), sign_in_again_oauth: user });
    const host = await open();
    expect($(host, "input")).toBeNull();
    await click(button(host, "Sign in again"));
    await settle();
    expect(onSignedIn).toHaveBeenCalledWith(user);
    expect(callsTo("sign_in_again_oauth")).toEqual([{ accountId: "a1" }]);
  });

  it("offers both ways when the server has both", async () => {
    backend({ check_homeserver: server(["password"], true) });
    const host = await open();
    await click(button(host, "Use a password instead"));
    expect($(host, "input[type=password]")).not.toBeNull();
    await click(button(host, "Use your browser instead"));
    expect($(host, "input[type=password]")).toBeNull();
  });

  it("counts failed attempts, then lets the user try again, and never deletes", async () => {
    backend({ sign_in_again_password: refuse });
    const host = await open();
    for (let left = MAX_ATTEMPTS - 1; left >= 1; left--) {
      await tryPassword(host, "wrong");
      expect(host.textContent).toContain("Wrong password.");
      expect(host.textContent).toContain(left === 1 ? "1 attempt left." : `${left} attempts left.`);
      expect($<HTMLInputElement>(host, "input[type=password]")!.value).toBe("");
    }
    await tryPassword(host, "wrong");
    expect(callsTo("sign_in_again_password")).toHaveLength(MAX_ATTEMPTS);
    expect($(host, "input[type=password]")).toBeNull();
    expect(button(host, "Delete data")).not.toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
    backend({ sign_in_again_password: user });
    await click(button(host, "Try again"));
    await tryPassword(host, "secret");
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it("does not count a server that cannot be reached as an attempt", async () => {
    backend({
      check_homeserver: () => {
        throw "Could not reach homeserver";
      },
    });
    const host = await open();
    expect(host.textContent).toContain("Could not reach homeserver");
    expect(host.textContent).not.toContain("left.");
    backend({ check_homeserver: server(["password"], false) });
    await click(button(host, "Check the server again"));
    await settle();
    expect($(host, "input[type=password]")).not.toBeNull();
  });

  it("says when the server has no way to sign in that Hearth supports", async () => {
    backend({ check_homeserver: server(["sso"], false) });
    const host = await open();
    expect(host.textContent).toContain("no way to sign in");
    expect(button(host, "Delete data")).not.toBeNull();
  });

  it("deletes only once confirmed", async () => {
    const host = await open();
    await click(button(host, "Delete data"));
    expect(host.textContent).toContain("encryption keys");
    await click(button(host, "Back"));
    expect(onDelete).not.toHaveBeenCalled();
    await click(button(host, "Delete data"));
    await click(button(host, "Delete and sign out"));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("can be put off, but not while a sign-in runs", async () => {
    const d = deferred<unknown>();
    backend({ sign_in_again_password: () => d.promise });
    const host = await open();
    await tryPassword(host, "secret");
    for (const text of ["Not now", "Delete data"]) expect((button(host, text) as HTMLButtonElement).disabled).toBe(true);
    d.resolve(user);
    await settle();
    await click(button(host, "Not now"));
    expect(onLater).toHaveBeenCalledTimes(1);
  });
});
