import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MembersPanel from "./MembersPanel";
import { resetPeople } from "./lib/people";
import { resetPresence } from "./lib/presence";
import { backend, callsTo, deferred, fire } from "./test/backend";
import { closeDialog, openedDialog } from "./lib/dialogs";
import { member } from "./test/fixtures";
import { $, $$, click, mount, settle, type } from "./test/mount";

type Members = ReturnType<typeof member>[];

beforeEach(() => {
  resetPeople();
  resetPresence();
  backend({ user_presence: {}, get_user_notes: {}, list_banned: [], room_permissions: { can_invite: false } });
});

function setup(roomId = "!a:hs.org") {
  const [id, setId] = createSignal(roomId);
  const onOpenProfile = vi.fn();
  const onClose = vi.fn();
  const host = mount(() => <MembersPanel roomId={id()} onOpenProfile={onOpenProfile} onClose={onClose} />);
  const names = () => $$(host, ".member-text strong").map((e) => e.textContent);
  return { host, setId, onOpenProfile, onClose, names };
}

describe("MembersPanel", () => {
  it("lists the members sorted by name, with the count in the title", async () => {
    backend({
      list_room_people: [member("@zed:hs.org", "zed"), member("@amy:hs.org", "Amy"), member("@bob:hs.org", null)] satisfies Members,
    });
    const { host, names } = setup();
    await settle();
    expect(names()).toEqual(["Amy", "bob", "zed"]);
    expect($(host, ".thread-title")!.textContent).toBe("Members — 3");
    expect(callsTo("list_room_people")).toEqual([{ roomId: "!a:hs.org" }]);
  });

  it("shows no count and no rows while loading", async () => {
    const d = deferred<Members>();
    backend({ list_room_people: () => d.promise });
    const { host, names } = setup();
    await settle();
    expect(names()).toEqual([]);
    expect($(host, ".thread-title")!.textContent).toBe("Members");
    d.resolve([member("@a:hs.org", "A")]);
    await settle();
    expect(names()).toEqual(["A"]);
  });

  it("says so when the list cannot be loaded", async () => {
    backend({
      list_room_people: () => {
        throw "boom";
      },
    });
    const { host, names } = setup();
    await settle();
    expect(names()).toEqual([]);
    expect($(host, ".error")?.textContent).toBe("Couldn't load the member list: boom");
  });

  it("keeps showing the previous room's members until the new room's arrive", async () => {
    const second = deferred<Members>();
    backend({
      list_room_people: (args: Record<string, unknown>) =>
        args.roomId === "!a:hs.org"
          ? [member("@a1:hs.org", "Alpha")]
          : second.promise,
    });
    const { names, setId } = setup();
    await settle();
    expect(names()).toEqual(["Alpha"]);

    setId("!b:hs.org");
    await settle();
    expect(names()).toEqual(["Alpha"]);

    second.resolve([member("@b1:hs.org", "Beta")]);
    await settle();
    expect(names()).toEqual(["Beta"]);
  });

  it("opens the profile of the clicked member, anchored on the row", async () => {
    backend({ list_room_people: [member("@a:hs.org", "A")] });
    const { host, onOpenProfile, onClose } = setup();
    await settle();
    const row = $(host, ".member-item")!;
    await click(row);
    expect(onOpenProfile).toHaveBeenCalledWith("@a:hs.org", row);
    await click($(host, 'button[title="Close"]'));
    expect(onClose).toHaveBeenCalled();
  });

  it("names members by the viewer's private alias", async () => {
    backend({
      get_user_notes: { "@a:hs.org": { alias: "Mom" } },
      list_room_people: [member("@a:hs.org", "Alice")],
    });
    const people = await import("./lib/people");
    await people.loadUserNotes();
    const { names } = setup();
    await settle();
    expect(names()).toEqual(["Mom"]);
  });

  const at = (name: string, level: number | null, membership: "joined" | "invited" = "joined") => ({
    ...member(`@${name.toLowerCase()}:hs.org`, name),
    power_level: level,
    membership,
  });
  const headings = (host: HTMLElement) => $$(host, ".member-heading").map((e) => e.textContent);

  it("lists admins, moderators, members and the invited under their headings", async () => {
    backend({
      list_room_people: [at("Zed", 0), at("Amy", 50), at("Bob", null), at("Eve", 0, "invited"), at("Cal", 0)],
    });
    const { host, names } = setup();
    await settle();
    expect(headings(host)).toEqual(["Admins · 1", "Moderators · 1", "Members · 2", "Invited · 1"]);
    expect(names()).toEqual(["Bob", "Amy", "Cal", "Zed", "Eve"]);
    // Admins and moderators carry a badge.
    expect($$(host, ".member-badge").map((b) => b.textContent)).toEqual(["Admin", "Mod"]);
  });

  it("filters by what is typed, also by alias, and says when nobody matches", async () => {
    backend({
      get_user_notes: { "@zed:hs.org": { alias: "Big Sister" } },
      list_room_people: [at("Zed", 0), at("Amy", 50)],
    });
    const people = await import("./lib/people");
    await people.loadUserNotes();
    const { host, names } = setup();
    await settle();
    const box = $<HTMLInputElement>(host, 'input[type="search"]')!;
    await type(box, "sister");
    expect(names()).toEqual(["Big Sister"]);
    await type(box, "nobody");
    expect(names()).toEqual([]);
    expect($(host, ".members-empty")!.textContent).toBe("Nobody matches.");
  });

  it("offers Invite only to those who may invite, and opens the invite window", async () => {
    backend({ list_room_people: [at("Amy", 0)], room_permissions: { can_invite: false } });
    const first = setup();
    await settle();
    expect($(first.host, 'button[title="Invite people"]')).toBeNull();

    backend({ room_permissions: { can_invite: true } });
    const second = setup("!b:hs.org");
    await settle();
    await click($(second.host, 'button[title="Invite people"]'));
    expect(openedDialog()).toMatchObject({ kind: "invite", roomId: "!b:hs.org" });
    closeDialog();
  });

  it("has a Banned switch only when there are banned people we may unban", async () => {
    backend({ list_room_people: [at("Amy", 0)], list_banned: [] });
    const none = setup();
    await settle();
    expect($(none.host, ".members-banned")).toBeNull();

    const banned = { user_id: "@troll:hs.org", display_name: "Troll", avatar: null, reason: "spam", banned_by: "@amy:hs.org", banned_by_name: "Amy" };
    const standing = { rank: 0, can_kick: false, can_ban: false, assignable_ranks: [], ignored: false };
    backend({ list_banned: [banned], user_permissions: { ...standing, can_unban: false } });
    const cannot = setup("!c:hs.org");
    await settle();
    expect($(cannot.host, ".members-banned")).toBeNull();

    backend({ user_permissions: { ...standing, can_unban: true } });
    const can = setup("!d:hs.org");
    await settle();
    const toggle = $(can.host, ".members-banned")!;
    expect(toggle.textContent).toBe("Banned (1)");
    await click(toggle);
    expect(can.host.textContent).toContain("Reason: spam");
    expect(can.host.textContent).toContain("Banned by Amy");
  });

  it("reads the list again when the room's member count changes, keeping the old one meanwhile", async () => {
    const again = deferred<ReturnType<typeof member>[]>();
    let calls = 0;
    backend({ list_room_people: () => (++calls === 1 ? [at("Amy", 0)] : again.promise) });
    const { names } = setup();
    await settle();
    const room = (count: number) => [{ op: "set", index: 0, value: { room_id: "!a:hs.org", member_count: count } }];
    fire("room-list", [{ op: "set", index: 0, value: { room_id: "!other:hs.org", member_count: 9 } }]);
    await settle();
    expect(calls).toBe(1);

    // The very first update can already be somebody joining.
    fire("room-list", room(2));
    await settle();
    expect(calls).toBe(2);
    // Any other change of the room leaves the count as it was.
    fire("room-list", room(2));
    await settle();
    expect(calls).toBe(2);
    expect(names()).toEqual(["Amy"]);
    again.resolve([at("Amy", 0), at("Bea", 0)]);
    await settle();
    expect(names()).toEqual(["Amy", "Bea"]);
  });

  it("reads the banned again when the member count changes: a ban shows once the sync brought it", async () => {
    const banned = { user_id: "@troll:hs.org", display_name: "Troll", avatar: null, reason: null, banned_by: "@amy:hs.org", banned_by_name: "Amy" };
    let bans: unknown[] = [];
    backend({
      list_room_people: [at("Amy", 0), at("Troll", 0)],
      list_banned: () => bans,
      user_permissions: { rank: 0, can_kick: false, can_ban: false, can_unban: true, assignable_ranks: [], ignored: false },
    });
    const { host } = setup();
    await settle();
    expect($(host, ".members-banned")).toBeNull();
    // The ban is in the room's state only after the member count dropped.
    bans = [banned];
    fire("room-list", [{ op: "set", index: 0, value: { room_id: "!a:hs.org", member_count: 1 } }]);
    await settle();
    fire("room-list", [{ op: "set", index: 0, value: { room_id: "!a:hs.org", member_count: 0 } }]);
    await settle();
    expect($(host, ".members-banned")!.textContent).toBe("Banned (1)");
  });

  it("draws only the rows that can be seen, however many people there are", async () => {
    backend({
      list_room_people: Array.from({ length: 5000 }, (_, i) => at(`P${String(i).padStart(4, "0")}`, 0)),
    });
    const { host, names } = setup();
    await settle();
    expect($(host, ".thread-title")!.textContent).toBe("Members — 5000");
    expect($$(host, ".member-item").length).toBeLessThan(80);
    expect(names()[0]).toBe("P0000");
    const scroller = $(host, ".member-scroll")!;
    scroller.scrollTop = 5000 * 48;
    scroller.dispatchEvent(new Event("scroll"));
    await settle();
    expect($$(host, ".member-item").length).toBeLessThan(80);
    expect(names()[names().length - 1]).toBe("P4999");
  });

  it("moves with the arrow keys, Home and End, one tab stop for the whole list", async () => {
    backend({ list_room_people: [at("Amy", 0), at("Bea", 0), at("Cal", 0)] });
    const { host } = setup();
    await settle();
    const rows = () => $$(host, ".member-item");
    expect(rows().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    const press = async (key: string) => {
      (document.activeElement ?? rows()[0]).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      await settle();
    };
    rows()[0].focus();
    await press("ArrowDown");
    expect(document.activeElement).toBe(rows()[1]);
    await press("End");
    expect(document.activeElement).toBe(rows()[2]);
    await press("ArrowDown");
    expect(document.activeElement).toBe(rows()[2]);
    await press("ArrowUp");
    expect(document.activeElement).toBe(rows()[1]);
    await press("Home");
    expect(document.activeElement).toBe(rows()[0]);
  });

  it("keeps the focus on the same person when the list is read again", async () => {
    let list = [at("Amy", 0), at("Bea", 0), at("Cal", 0)];
    backend({ list_room_people: () => list });
    const { host } = setup();
    await settle();
    const bea = $$(host, ".member-item")[1];
    bea.focus();
    list = [at("Abe", 0), at("Amy", 0), at("Bea", 0), at("Cal", 0)];
    fire("room-list", [{ op: "set", index: 0, value: { room_id: "!a:hs.org", member_count: 1 } }]);
    fire("room-list", [{ op: "set", index: 0, value: { room_id: "!a:hs.org", member_count: 2 } }]);
    await settle();
    expect($$(host, ".member-item").length).toBe(4);
    expect(document.activeElement).toBe(bea);
    expect(bea.isConnected).toBe(true);
  });
});
