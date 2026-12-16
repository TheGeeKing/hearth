import { afterEach, describe, expect, it } from "vitest";
import { setPref } from "./lib/prefs";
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

describe("listSections with sub-spaces", () => {
  const tree = [
    roomSummary({ room_id: "!top", name: "Top", is_space: true, children: ["!t1", "!sub", "!t2"] }),
    roomSummary({ room_id: "!t1", name: "t1", last_activity: 9 }),
    roomSummary({ room_id: "!t2", name: "t2", last_activity: 1, favourite: true }),
    roomSummary({ room_id: "!sub", name: "Sub", is_space: true, children: ["!s1", "!s2", "!deep"] }),
    roomSummary({ room_id: "!s1", name: "s1", last_activity: 5, unread_mentions: 2, unread_notifications: 2 }),
    roomSummary({ room_id: "!s2", name: "s2", last_activity: 4 }),
    roomSummary({ room_id: "!deep", name: "Deep", is_space: true, children: ["!d1"] }),
    roomSummary({ room_id: "!d1", name: "d1", last_activity: 3, unread_notifications: 1 }),
  ];
  const keys = (sections: ReturnType<typeof listSections>) => sections.map((s) => s.key);
  afterEach(() => setPref("collapsedSpaces", []));

  it("lists the space's own rooms in sections, then each sub-space as a group, depth first", () => {
    const sections = listSections(tree, "!top", none);
    expect(sections.map((s) => s.title)).toEqual(["Favourites", "Rooms", "Sub", "Deep"]);
    expect(sections.map((s) => s.group?.depth)).toEqual([undefined, undefined, 1, 2]);
    expect(ids(sections)).toEqual(["!t2", "!t1", "!s1", "!s2", "!d1"]);
    expect(new Set(keys(sections)).size).toBe(4);
  });

  it("draws a folded group as its header only, and counts what is inside, muted rooms left out", () => {
    setPref("collapsedSpaces", ["!sub"]);
    const sections = listSections(tree, "!top", none);
    expect(sections.map((s) => s.title)).toEqual(["Favourites", "Rooms", "Sub"]);
    expect(ids(sections)).toEqual(["!t2", "!t1"]);
    expect(sections[2].group).toMatchObject({ folded: true, unread: 2 });
    expect(listSections(tree, "!top", new Set(["!s1"]))[2].group?.unread).toBe(true);
    expect(listSections(tree, "!top", new Set(["!s1", "!d1"]))[2].group?.unread).toBe(false);
  });

  it("keeps the selected room visible in a folded group, whatever its depth", () => {
    setPref("collapsedSpaces", ["!sub"]);
    expect(ids(listSections(tree, "!top", none, undefined, "!s2"))).toEqual(["!t2", "!t1", "!s2"]);
    expect(ids(listSections(tree, "!top", none, undefined, "!d1"))).toEqual(["!t2", "!t1", "!d1"]);
    setPref("collapsedSpaces", ["!deep"]);
    expect(ids(listSections(tree, "!top", none, undefined, "!d1"))).toEqual(["!t2", "!t1", "!s1", "!s2", "!d1"]);
  });

  it("filters inside sub-spaces, and drops a group nothing passes", () => {
    const unread = (r: { unread_notifications: number }) => r.unread_notifications > 0;
    const sections = listSections(tree, "!top", none, unread);
    expect(sections.map((s) => s.title)).toEqual(["Sub", "Deep"]);
    expect(ids(sections)).toEqual(["!s1", "!d1"]);
    const onlyTop = listSections(tree, "!top", none, (r) => r.room_id === "!t1");
    expect(onlyTop.map((s) => s.title)).toEqual(["Rooms"]);
    // The group is not hidden by the selection when the filter refuses everything in it.
    setPref("collapsedSpaces", ["!sub"]);
    expect(ids(listSections(tree, "!top", none, (r) => r.room_id === "!t1", "!s1"))).toEqual(["!t1"]);
  });

  it("shows a room that two sub-spaces list under each, and each room once per group", () => {
    const rooms = [
      roomSummary({ room_id: "!top", is_space: true, children: ["!p1", "!p2"] }),
      roomSummary({ room_id: "!p1", is_space: true, children: ["!r", "!r"] }),
      roomSummary({ room_id: "!p2", is_space: true, children: ["!r"] }),
      roomSummary({ room_id: "!r", name: "r" }),
    ];
    expect(ids(listSections(rooms, "!top", none))).toEqual(["!r", "!r"]);
  });

  it("shows nothing for a space the list doesn't have", () => {
    expect(listSections(tree, "!left", none)).toEqual([]);
  });
});
