import { describe, expect, it } from "vitest";
import { listSections } from "./RoomList";
import { roomSummary } from "./test/fixtures";

const rooms = [
  roomSummary({ room_id: "!dm:hs.org", name: "Maya", is_dm: true, unread_notifications: 2, last_activity: 5 }),
  roomSummary({ room_id: "!dm2:hs.org", name: "Sam", is_dm: true, last_activity: 4 }),
  roomSummary({ room_id: "!fav:hs.org", name: "Fav", is_dm: true, favourite: true, last_activity: 3 }),
  roomSummary({ room_id: "!inv:hs.org", name: "Invited", is_dm: true, is_invite: true }),
  roomSummary({ room_id: "!g:hs.org", name: "Garden", is_space: true, children: ["!a:hs.org", "!b:hs.org"] }),
  roomSummary({ room_id: "!a:hs.org", name: "A", last_activity: 2 }),
  roomSummary({ room_id: "!b:hs.org", name: "B", unread_notifications: 1, last_activity: 1 }),
];
const ids = (sections: ReturnType<typeof listSections>) => sections.flatMap((s) => s.rooms.map((r) => r.room_id));
const none = new Set<string>();

describe("listSections with a filter", () => {
  it("lists everything when there is no filter", () => {
    expect(ids(listSections(rooms, "home", none))).toEqual(["!inv:hs.org", "!fav:hs.org", "!dm:hs.org", "!dm2:hs.org"]);
    expect(ids(listSections(rooms, "home", none, undefined))).toEqual(ids(listSections(rooms, "home", none)));
  });

  it("leaves out the rooms the filter refuses, in every section", () => {
    const unread = (r: { unread_notifications: number }) => r.unread_notifications > 0;
    expect(ids(listSections(rooms, "home", none, unread))).toEqual(["!dm:hs.org"]);
    // The favourite and the invitation are refused too, whatever their section.
    const sections = listSections(rooms, "home", none, (r) => r.room_id !== "!dm:hs.org");
    expect(sections.map((s) => s.title)).toEqual(["Invites", "Favourites", "Direct messages"]);
    expect(ids(sections)).not.toContain("!dm:hs.org");
  });

  it("drops a section that has nothing left", () => {
    const sections = listSections(rooms, "home", none, (r) => r.favourite);
    expect(sections.map((s) => s.title)).toEqual(["Favourites"]);
    expect(listSections(rooms, "home", none, () => false)).toEqual([]);
  });

  it("filters inside a space without losing what the space lists", () => {
    expect(ids(listSections(rooms, "!g:hs.org", none, (r) => r.unread_notifications > 0))).toEqual(["!b:hs.org"]);
    expect(ids(listSections(rooms, "!g:hs.org", none, (r) => r.room_id === "!a:hs.org"))).toEqual(["!a:hs.org"]);
  });

  it("is the order the sidebar draws", () => {
    const keep = (r: { room_id: string }) => r.room_id !== "!dm2:hs.org";
    expect(ids(listSections(rooms, "home", none, keep))).toEqual(["!inv:hs.org", "!fav:hs.org", "!dm:hs.org"]);
  });
});
