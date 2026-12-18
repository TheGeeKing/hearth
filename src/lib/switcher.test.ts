import { afterEach, describe, expect, it } from "vitest";
import { backend } from "../test/backend";
import { findPlaces, matchText, MATCH, oneEditApart } from "./switcher";
import { noteOpened, recentRooms, resetRecentRooms } from "./recentRooms";
import { roomSummary } from "../test/fixtures";
import { resetPeople, saveUserNote } from "./people";

const room = (id: string, name: string, over: Parameters<typeof roomSummary>[0] = {}) =>
  roomSummary({ room_id: id, name, ...over });
const names = (places: { room: { name: string } }[]) => places.map((p) => p.room.name);

describe("oneEditApart", () => {
  it.each([
    ["garden", "gardens", true],
    ["garden", "gardn", true],
    ["garden", "gardan", true],
    ["garden", "gadren", true],
    ["garden", "gaarden", true],
    ["garden", "gardenss", false],
    ["garden", "gradan", false],
    ["garden", "garden", true],
  ])("%s and %s", (a, b, apart) => expect(oneEditApart(a, b)).toBe(apart));
});

describe("matchText", () => {
  it("ranks exact above starts above a word above contains above one typo", () => {
    const texts = ["book", "book club", "the book club", "notebook", "bok"];
    const scores = texts.map((t) => matchText(t, "book"));
    expect(scores).toEqual([MATCH.exact, MATCH.starts, MATCH.word, MATCH.contains, MATCH.typo]);
    expect(MATCH.exact).toBeGreaterThan(MATCH.starts);
    expect(MATCH.starts).toBeGreaterThan(MATCH.word);
    expect(MATCH.word).toBeGreaterThan(MATCH.contains);
    expect(MATCH.contains).toBeGreaterThan(MATCH.typo);
  });

  it("takes words in any order, each at the start of a word", () => {
    expect(matchText("book club", "club bo")).toBe(MATCH.word);
    expect(matchText("book club", "club zz")).toBe(MATCH.none);
  });

  it("forgives a typo only from four letters", () => {
    expect(matchText("garden", "gardn")).toBe(MATCH.typo);
    expect(matchText("cat", "cut")).toBe(MATCH.none);
    expect(matchText("garden club", "gadren")).toBe(MATCH.typo);
  });
});

describe("findPlaces", () => {
  const rooms = [
    room("!a", "notebooks", { last_activity: 5 }),
    room("!b", "the book club", { last_activity: 4 }),
    room("!c", "book club", { last_activity: 3 }),
    room("!d", "book", { last_activity: 2 }),
    room("!e", "bok", { last_activity: 1 }),
    room("!f", "unrelated", { last_activity: 9 }),
  ];

  it("orders by the kind of match, whatever the activity", () => {
    expect(names(findPlaces(rooms, "book", []))).toEqual(["book", "book club", "the book club", "notebooks", "bok"]);
  });

  it("breaks a tie with what was opened last, then with activity", () => {
    const tied = [room("!x", "alpha one", { last_activity: 9 }), room("!y", "alpha two", { last_activity: 1 }), room("!z", "alpha three", { last_activity: 5 })];
    expect(names(findPlaces(tied, "alpha", []))).toEqual(["alpha one", "alpha three", "alpha two"]);
    expect(names(findPlaces(tied, "alpha", ["!y"]))).toEqual(["alpha two", "alpha one", "alpha three"]);
  });

  it("lists the rooms opened last, then the others by activity, when nothing is typed", () => {
    const list = [room("!a", "A", { last_activity: 1 }), room("!b", "B", { last_activity: 9 }), room("!c", "C", { last_activity: 5 })];
    expect(names(findPlaces(list, "", ["!a"]))).toEqual(["A", "B", "C"]);
    expect(names(findPlaces(list, "  ", []))).toEqual(["B", "C", "A"]);
  });

  it("never puts an invitation, a request or a conversation left above joined rooms when nothing is typed", () => {
    const list = [
      room("!inv", "Invite", { is_invite: true, last_activity: 99 }),
      room("!ask", "Request", { is_knocked: true, last_activity: 98 }),
      room("!gone", "Left them", { is_dm: true, dm_user: "@x:hs.org", is_empty: true, last_activity: 97 }),
      room("!ok", "Joined", { last_activity: 1 }),
    ];
    expect(names(findPlaces(list, "", []))).toEqual(["Joined", "Left them", "Request", "Invite"]);
  });

  it("puts an invitation below a joined room that matches as well", () => {
    const list = [room("!inv", "Book club", { is_invite: true, last_activity: 99 }), room("!ok", "Book club", { last_activity: 1 })];
    expect(findPlaces(list, "book", []).map((p) => p.room.room_id)).toEqual(["!ok", "!inv"]);
  });

  it("forgives accents and case", () => {
    const list = [room("!a", "Café Zoë")];
    expect(names(findPlaces(list, "CAFE zoe", []))).toEqual(["Café Zoë"]);
    expect(names(findPlaces(list, "café", []))).toEqual(["Café Zoë"]);
  });

  it("finds a conversation by the person's ID, a room by its address, and a space by its name", () => {
    const list = [
      room("!dm", "Maya Q", { is_dm: true, dm_user: "@maya:hs.org" }),
      room("!r", "general", { aliases: ["#town-square:hs.org"] }),
      room("!s", "Garden Club", { is_space: true }),
    ];
    expect(names(findPlaces(list, "maya", []))).toEqual(["Maya Q"]);
    expect(names(findPlaces(list, "town-sq", []))).toEqual(["general"]);
    expect(names(findPlaces(list, "garden", []))).toEqual(["Garden Club"]);
  });

  it("finds a conversation by the name of the person", () => {
    const dm = room("!dm", "Priya Shah", { is_dm: true, dm_user: "@priya:hs.org" });
    expect(names(findPlaces([dm], "shah", []))).toEqual(["Priya Shah"]);
  });

  it("finds a conversation by the alias given to the person, as well as by their name", async () => {
    backend({ set_user_note: ({ userId, alias, note }: { userId: string; alias: string; note: string }) => ({ [userId]: { alias, note } }) });
    const dm = room("!dm", "Priya Shah", { is_dm: true, dm_user: "@priya:hs.org" });
    await saveUserNote("@priya:hs.org", "Big Sister", "");
    try {
      expect(names(findPlaces([dm], "big sis", []))).toEqual(["Priya Shah"]);
      expect(names(findPlaces([dm], "shah", []))).toEqual(["Priya Shah"]);
    } finally {
      resetPeople();
    }
  });

  it("finds a name with one typo, not one with two", () => {
    const list = [room("!a", "general")];
    expect(names(findPlaces(list, "genreal", []))).toEqual(["general"]);
    expect(names(findPlaces(list, "gneeral", []))).toEqual(["general"]);
    expect(names(findPlaces(list, "gnrnal", []))).toEqual([]);
  });
});

describe("recentRooms", () => {
  afterEach(resetRecentRooms);
  it("lists the latest first and leaves out the room on screen", () => {
    noteOpened("!a");
    noteOpened("!b");
    noteOpened("!c");
    noteOpened("!a");
    expect(recentRooms("!a")).toEqual(["!c", "!b"]);
    expect(recentRooms(null)).toEqual(["!a", "!c", "!b"]);
  });
  it("forgets them for the next account", () => {
    noteOpened("!a");
    resetRecentRooms();
    expect(recentRooms(null)).toEqual([]);
  });
});
