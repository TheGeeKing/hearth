import { afterEach, describe, expect, it, vi } from "vitest";
import { loadUserNotes, resetPeople } from "../lib/people";
import { InviteView } from "./InviteView";
import { backend, callsTo, deferred } from "../test/backend";
import { roomSummary } from "../test/fixtures";
import { $, byText, click, mount, settle } from "../test/mount";

type Invite = {
  inviter_id: string | null;
  inviter_name: string | null;
  is_dm: boolean;
};

const room = roomSummary({ room_id: "!inv:hs.org", name: "Book club", is_invite: true });

afterEach(resetPeople);

describe("InviteView", () => {
  it("shows a loading line, then who invited you", async () => {
    const d = deferred<Invite>();
    backend({ invite_details: () => d.promise });
    const host = mount(() => <InviteView room={room} onDeclined={() => {}} />);
    await settle();
    expect(host.textContent).toContain("Loading invite…");
    d.resolve({ inviter_id: "@amy:hs.org", inviter_name: "Amy", is_dm: false });
    await settle();
    expect(host.textContent).not.toContain("Loading invite…");
    expect($(host, "p strong")!.textContent).toBe("Amy");
    expect(host.textContent).toContain("invited you to join this room.");
    expect($(host, ".small")!.textContent).toBe("@amy:hs.org");
    expect($(host, "h2")!.textContent).toBe("Book club");
  });

  it("words a DM invite differently, and falls back to the user id, then to 'Someone'", async () => {
    backend({ invite_details: { inviter_id: "@amy:hs.org", inviter_name: null, is_dm: true } });
    const a = mount(() => <InviteView room={room} onDeclined={() => {}} />);
    await settle();
    expect($(a, "p strong")!.textContent).toBe("@amy:hs.org");
    expect(a.textContent).toContain("wants to chat with you.");

    backend({ invite_details: { inviter_id: null, inviter_name: null, is_dm: false } });
    const b = mount(() => <InviteView room={roomSummary({ room_id: "!other:hs.org" })} onDeclined={() => {}} />);
    await settle();
    expect($(b, "p strong")!.textContent).toBe("Someone");
  });

  it("names the inviter and the room by the private alias, and still shows the ID", async () => {
    backend({
      invite_details: { inviter_id: "@amy:hs.org", inviter_name: "Amy", is_dm: true },
      get_user_notes: { "@amy:hs.org": { alias: "Sis" } },
    });
    await loadUserNotes();
    const dm = roomSummary({ name: "Amy", is_invite: true, dm_user: "@amy:hs.org" });
    const host = mount(() => <InviteView room={dm} onDeclined={() => {}} />);
    await settle();
    expect($(host, "p strong")!.textContent).toBe("Sis");
    expect($(host, "h2")!.textContent).toBe("Sis");
    expect($(host, ".small")!.textContent).toBe("@amy:hs.org");
  });

  it("Accept asks the backend to join", async () => {
    backend({ invite_details: { inviter_id: null, inviter_name: null, is_dm: false }, accept_invite: undefined });
    const host = mount(() => <InviteView room={room} onDeclined={() => {}} />);
    await settle();
    await click(byText(host, "Accept", "button"));
    expect(callsTo("accept_invite")).toEqual([{ roomId: "!inv:hs.org" }]);
  });

  it("Decline declines, then tells the parent", async () => {
    backend({ invite_details: { inviter_id: null, inviter_name: null, is_dm: false }, decline_invite: undefined });
    const onDeclined = vi.fn();
    const host = mount(() => <InviteView room={room} onDeclined={onDeclined} />);
    await settle();
    await click(byText(host, "Decline", "button"));
    expect(callsTo("decline_invite")).toEqual([{ roomId: "!inv:hs.org" }]);
    expect(onDeclined).toHaveBeenCalledTimes(1);
  });

  it("a failed decline shows the error and keeps the invite on screen", async () => {
    backend({
      invite_details: { inviter_id: null, inviter_name: null, is_dm: false },
      decline_invite: () => {
        throw "network down";
      },
    });
    const onDeclined = vi.fn();
    const host = mount(() => <InviteView room={room} onDeclined={onDeclined} />);
    await settle();
    await click(byText(host, "Decline", "button"));
    expect($(host, ".error")!.textContent).toContain("network down");
    expect(onDeclined).not.toHaveBeenCalled();
  });

  it("disables both buttons while joining", async () => {
    const d = deferred<void>();
    backend({ invite_details: { inviter_id: null, inviter_name: null, is_dm: false }, accept_invite: () => d.promise });
    const host = mount(() => <InviteView room={room} onDeclined={() => {}} />);
    await settle();
    (byText(host, "Accept", "button") as HTMLButtonElement).click();
    await settle();
    expect((byText(host, "Joining…", "button") as HTMLButtonElement).disabled).toBe(true);
    expect((byText(host, "Decline", "button") as HTMLButtonElement).disabled).toBe(true);
    d.resolve();
    await settle();
    expect(byText(host, "Accept", "button")).toBeDefined();
  });
});
