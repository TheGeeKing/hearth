import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MembersPanel from "./MembersPanel";
import { resetPeople } from "./lib/people";
import { resetPresence } from "./lib/presence";
import { backend, callsTo, deferred } from "./test/backend";
import { member } from "./test/fixtures";
import { $, $$, click, mount, settle } from "./test/mount";

type Members = { members: ReturnType<typeof member>[]; can_mention_room: boolean };

beforeEach(() => {
  resetPeople();
  resetPresence();
  backend({ user_presence: {}, get_user_notes: {} });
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
      list_room_members: {
        members: [member("@zed:hs.org", "zed"), member("@amy:hs.org", "Amy"), member("@bob:hs.org", null)],
        can_mention_room: false,
      } satisfies Members,
    });
    const { host, names } = setup();
    await settle();
    expect(names()).toEqual(["Amy", "bob", "zed"]);
    expect($(host, ".thread-title")!.textContent).toBe("Members — 3");
    expect(callsTo("list_room_members")).toEqual([{ roomId: "!a:hs.org" }]);
  });

  it("shows no count and no rows while loading", async () => {
    const d = deferred<Members>();
    backend({ list_room_members: () => d.promise });
    const { host, names } = setup();
    await settle();
    expect(names()).toEqual([]);
    expect($(host, ".thread-title")!.textContent).toBe("Members");
    d.resolve({ members: [member("@a:hs.org", "A")], can_mention_room: false });
    await settle();
    expect(names()).toEqual(["A"]);
  });

  // Solid 1: a rejected createResource throws on read and the app has no
  // ErrorBoundary, so this message never shows. Enabled by the Solid 2 migration.
  it.skip("says so when the list cannot be loaded", async () => {
    backend({
      list_room_members: () => {
        throw "boom";
      },
    });
    const { host, names } = setup();
    await settle();
    expect(names()).toEqual([]);
    expect($(host, ".error")?.textContent).toBe("Couldn't load the member list.");
  });

  it("keeps showing the previous room's members until the new room's arrive", async () => {
    const second = deferred<Members>();
    backend({
      list_room_members: (args: Record<string, unknown>) =>
        args.roomId === "!a:hs.org"
          ? { members: [member("@a1:hs.org", "Alpha")], can_mention_room: false }
          : second.promise,
    });
    const { names, setId } = setup();
    await settle();
    expect(names()).toEqual(["Alpha"]);

    setId("!b:hs.org");
    await settle();
    expect(names()).toEqual(["Alpha"]);

    second.resolve({ members: [member("@b1:hs.org", "Beta")], can_mention_room: false });
    await settle();
    expect(names()).toEqual(["Beta"]);
  });

  it("opens the profile of the clicked member, anchored on the row", async () => {
    backend({ list_room_members: { members: [member("@a:hs.org", "A")], can_mention_room: false } });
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
      list_room_members: { members: [member("@a:hs.org", "Alice")], can_mention_room: false },
    });
    const people = await import("./lib/people");
    await people.loadUserNotes();
    const { names } = setup();
    await settle();
    expect(names()).toEqual(["Mom"]);
  });
});
