import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuAction, MenuItem, Submenu } from "./ContextMenu";
import type { RoomMenuInfo, RoomSummary } from "./lib/api";
import { muteRoom, resetMutes } from "./lib/mute";
import { configureRoomMenu, resetRoomMenu, roomMenuItems, type RoomMenuContext } from "./RoomMenu";
import { backend, callsTo } from "./test/backend";
import { roomSummary } from "./test/fixtures";
import { resetToasts, toasts } from "./lib/toast";

const info = (over: Partial<RoomMenuInfo> = {}): RoomMenuInfo => ({
  can_invite: true,
  can_edit_space: false,
  can_be_dm: false,
  spaces: [{ room_id: "!garden:x", contains: true }],
  verified: false,
  ignored: false,
  ...over,
});
const garden = roomSummary({ room_id: "!garden:x", name: "Garden Club", is_space: true, children: ["!general:x", "!photos:x"] });
const attic = roomSummary({ room_id: "!attic:x", name: "Attic", is_space: true });
const general = roomSummary({ room_id: "!general:x", name: "general" });
const photos = roomSummary({ room_id: "!photos:x", name: "photos", unread_notifications: 2 });
const maya = roomSummary({ room_id: "!dm:x", name: "Maya", is_dm: true, dm_user: "@maya:x" });
const club = roomSummary({ room_id: "!club:x", name: "Book club", is_invite: true });
const onOpenRoom = vi.fn();
const onGone = vi.fn();
const onOpenSpaceHome = vi.fn();

beforeEach(() => configureRoomMenu({ rooms: () => [garden, attic, general, photos, maya, club], onOpenRoom, onGone, onOpenSpaceHome }));
afterEach(() => {
  resetRoomMenu();
  resetMutes();
  resetToasts();
  vi.clearAllMocks();
});

const said = () => toasts().map((t) => t.text);
const last = (items: MenuItem[]) => items[items.length - 1];
/** The menu as read: groups split by "|", ticks shown. */
const read = (items: MenuItem[]) =>
  items
    .map((i) => {
      if (i === "separator") return "|";
      if ("heading" in i) return `# ${i.heading}`;
      return "row" in i ? i.row : `${i.checked ? "✓ " : ""}${i.label}`;
    })
    .join(" · ");
const menuOf = (room: RoomSummary, context: RoomMenuContext = { info: info() }) => read(roomMenuItems(room, context));
const entry = (room: RoomSummary, label: string, context: RoomMenuContext = { info: info() }) =>
  roomMenuItems(room, context).find((i) => i !== "separator" && "label" in i && i.label === label);
const choose = (room: RoomSummary, label: string, context?: RoomMenuContext) =>
  (entry(room, label, context) as MenuAction).onClick();
const open = async (item: MenuItem | undefined) => {
  const sub = item as Submenu;
  return sub.items ?? (await sub.load());
};

describe("the entries of each kind of row", () => {
  it("a room", () => {
    expect(menuOf(general)).toBe(
      "# general · Mark as unread · | · Favourite · Low priority · | · Invite people · Copy room link · | · Add to space · | · " +
        "Notifications · | · Room settings · | · Leave room",
    );
  });

  it("a room, with what applies to it ticked, and without what isn't allowed", () => {
    expect(menuOf({ ...photos, favourite: true }, { info: info({ can_invite: false, spaces: [] }) })).toBe(
      "# photos · Mark as read · | · ✓ Favourite · Low priority · | · Copy room link · | · Notifications · | · Room settings · | · Leave room",
    );
  });

  it("a room with one other person can become a conversation", () => {
    expect(menuOf(general, { info: info({ can_be_dm: true }) })).toContain("Room settings · Turn into a direct message");
  });

  it("a conversation", () => {
    expect(menuOf(maya)).toBe(
      "# Maya · Mark as unread · Favourite · Low priority · | · View profile · Edit alias · Verify · | · Notifications · | · " +
        "Turn into a room · | · Ignore · Leave conversation",
    );
  });

  it("a conversation with someone verified and ignored", () => {
    const menu = menuOf(maya, { info: info({ verified: true, ignored: true }) });
    expect(menu).toContain("Edit alias · | ·");
    expect(menu).toContain("Stop ignoring · Leave conversation");
  });

  it("a conversation with several people has nothing about one person", () => {
    expect(menuOf({ ...maya, dm_user: null })).toBe(
      "# Maya · Mark as unread · Favourite · Low priority · | · Notifications · | · Turn into a room · | · Leave conversation",
    );
  });

  it("a space", () => {
    expect(menuOf(garden)).toBe(
      "# Garden Club · Space home · | · Mark all as read · | · Invite people · Copy space link · | · Mute · | · Space settings · | · Leave space",
    );
    expect(menuOf(attic, { info: info({ can_invite: false }) })).toBe(
      "# Attic · Space home · | · Copy space link · | · Mute · | · Space settings · | · Leave space",
    );
  });

  it("a space we may change also has Add, after the invitations", async () => {
    const editor = { info: info({ can_edit_space: true }) };
    expect(menuOf(garden, editor)).toBe(
      "# Garden Club · Space home · | · Mark all as read · | · Invite people · Copy space link · | · Add · | · Mute · | · Space settings · | · Leave space",
    );
    const add = await open(entry(garden, "Add", editor));
    expect(read(add)).toBe("New room · New video room · New space · Existing rooms");
    // Without knowing yet what we may do, nothing is offered that we might not be allowed.
    expect(menuOf(garden, {})).not.toContain("Add");
    expect(menuOf(attic, { info: info({ can_edit_space: false }) })).not.toContain("Add");
  });

  it("Space home shows the home, not the room it was last on", () => {
    void choose(garden, "Space home");
    expect(onOpenSpaceHome).toHaveBeenCalledWith("!garden:x");
    expect(onOpenRoom).not.toHaveBeenCalled();
  });

  it("an invitation, and a request sent", () => {
    expect(menuOf(club)).toBe("# Book club · Accept · | · Decline · Decline and ignore sender");
    expect(menuOf({ ...club, is_invite: false, is_knocked: true })).toBe("# Book club · Cancel request");
  });

  it("every entry of the first level has an icon", () => {
    for (const room of [general, maya, garden, club, { ...club, is_invite: false, is_knocked: true }]) {
      for (const item of roomMenuItems(room, { info: info({ can_be_dm: true }) })) {
        if (item !== "separator" && "label" in item) expect(item.icon, item.label).toBeDefined();
      }
    }
  });
});

describe("what the entries do", () => {
  it("marks, tags and moves", async () => {
    backend({ set_room_unread: undefined, set_room_tag: undefined, set_room_direct: undefined });
    await choose(general, "Mark as unread");
    await choose(photos, "Mark as read");
    expect(callsTo("set_room_unread")).toEqual([
      { roomId: "!general:x", unread: true },
      { roomId: "!photos:x", unread: false },
    ]);
    await choose(general, "Low priority");
    await choose({ ...general, favourite: true }, "Favourite");
    expect(callsTo("set_room_tag")).toEqual([
      { roomId: "!general:x", tag: "low_priority" },
      { roomId: "!general:x", tag: null },
    ]);
    await choose(maya, "Turn into a room");
    await choose(general, "Turn into a direct message", { info: info({ can_be_dm: true }) });
    expect(callsTo("set_room_direct")).toEqual([
      { roomId: "!dm:x", direct: false },
      { roomId: "!general:x", direct: true },
    ]);
  });

  it("offers the spaces we may change, ticked, and adds or removes", async () => {
    backend({ set_space_child: undefined });
    const spaces = [...info().spaces, { room_id: "!attic:x", contains: false }, { room_id: "!unlisted:x", contains: false }];
    const items = await open(entry(general, "Add to space", { info: info({ spaces }) }));
    expect(read(items)).toBe("Attic · ✓ Garden Club");
    await (items[0] as MenuAction).onClick();
    await (items[1] as MenuAction).onClick();
    expect(callsTo("set_space_child")).toEqual([
      { spaceId: "!attic:x", roomId: "!general:x", inside: true },
      { spaceId: "!garden:x", roomId: "!general:x", inside: false },
    ]);
    expect(said()).toEqual(["Added to Attic", "Removed from Garden Club"]);
  });

  it("has the level, then the mute of this device, in one submenu", async () => {
    backend({ room_push_mode: { custom: "mentions", effective: "mentions" } });
    const items = await open(entry(general, "Notifications"));
    expect(read(items)).toBe(
      "Account default (mentions and keywords) · Every message · ✓ Mentions and keywords · Nothing · | · Mute for…",
    );
    expect(read(await open(last(items)))).toContain("For 15 minutes · For 1 hour");
  });

  it("can still mute when the level cannot be read", async () => {
    backend({
      room_push_mode: () => {
        throw "no rules";
      },
    });
    expect(read(await open(entry(general, "Notifications")))).toBe("Could not load: no rules · | · Mute for…");
  });

  it("says when it is muted, and takes it back", async () => {
    backend({
      room_push_mode: { custom: null, effective: "all" },
      set_room_mute: ({ roomId, until }: Record<string, unknown>) => (until === null ? {} : { [roomId as string]: until }),
    });
    await muteRoom("!general:x", null);
    expect((entry(general, "Notifications") as Submenu).hint).toBe("muted");
    const items = await open(entry(general, "Notifications"));
    expect(read(items)).toMatch(/Unmute$/);
    await (last(items) as MenuAction).onClick();
    expect((entry(general, "Notifications") as Submenu).hint).toBeUndefined();
  });

  it("marks every unread room of a space, and reports one that fails", async () => {
    const extra = roomSummary({ room_id: "!seeds:x", name: "seeds", marked_unread: true });
    const space = { ...garden, children: ["!general:x", "!seeds:x", "!photos:x", "!club:x"] };
    configureRoomMenu({ rooms: () => [space, general, extra, photos, club], onOpenRoom, onGone });
    backend({
      set_room_unread: ({ roomId }: Record<string, unknown>) => {
        if (roomId === "!seeds:x") throw "offline";
      },
    });
    await expect(choose(space, "Mark all as read")).rejects.toBe("offline");
    expect(callsTo("set_room_unread")).toEqual([
      { roomId: "!seeds:x", unread: false },
      { roomId: "!photos:x", unread: false },
    ]);
  });

  it("answers an invitation, and cancels a request", async () => {
    backend({ accept_invite: undefined, decline_invite: undefined, cancel_knock: undefined });
    await choose(club, "Accept");
    expect(onOpenRoom).toHaveBeenCalledWith("!club:x");
    await choose(club, "Decline");
    expect(onGone).toHaveBeenCalledTimes(1);
    await choose({ ...club, is_invite: false, is_knocked: true }, "Cancel request");
    expect(callsTo("cancel_knock")).toEqual([{ roomId: "!club:x" }]);
    expect(onGone).toHaveBeenCalledTimes(2);
  });

  it("an accepted space opens its home, not a conversation", async () => {
    backend({ accept_invite: undefined });
    await choose({ ...club, is_space: true }, "Accept");
    expect(onOpenRoom).not.toHaveBeenCalled();
    expect(onOpenSpaceHome).toHaveBeenCalledWith("!club:x");
  });
});

describe("when what is allowed isn't known yet", () => {
  it("shows the entries that depend on it, and the spaces once they are in", async () => {
    const later = Promise.resolve(info());
    expect(menuOf(general, { info: null, later })).toBe(menuOf(general));
    expect(read(await open(entry(general, "Add to space", { info: null, later })))).toBe("✓ Garden Club");
    const none = Promise.resolve(info({ spaces: [] }));
    expect(read(await open(entry(general, "Add to space", { info: null, later: none })))).toBe("# No space you can change");
  });
});
