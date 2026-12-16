import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { buildFilter, listFilter, listFilterText, resetListFilter, setListFilter, setListFilterText } from "./listFilter";
import { roomSummary } from "../test/fixtures";

describe("listFilter", () => {
  it("holds nothing at first, then the function itself, then nothing again", () => {
    expect(listFilter()).toBeNull();
    const dms = (r: { is_dm: boolean }) => r.is_dm;
    setListFilter(dms);
    flush();
    // The function is stored, not called as an update.
    expect(listFilter()).toBe(dms);
    expect(listFilter()?.(roomSummary({ is_dm: true }))).toBe(true);
    resetListFilter();
    flush();
    expect(listFilter()).toBeNull();
  });
});

describe("buildFilter", () => {
  const rooms = {
    read: roomSummary({ room_id: "!read", name: "Read" }),
    unread: roomSummary({ room_id: "!unread", name: "Fresh news", unread_notifications: 2 }),
    mutedUnread: roomSummary({ room_id: "!muted", name: "Noisy", unread_notifications: 9 }),
    invite: roomSummary({ room_id: "!invite", name: "Book club", is_invite: true }),
    fav: roomSummary({ room_id: "!fav", name: "Favourite", favourite: true }),
    dm: roomSummary({ room_id: "!dm", name: "Maya", is_dm: true, dm_user: "@maya:hs.org" }),
  };
  const all = Object.values(rooms);
  const ids = (f: ReturnType<typeof buildFilter>) => all.filter((r) => !f || f(r)).map((r) => r.room_id);
  const base = { chip: "all" as const, text: "", open: null, muted: new Set(["!muted"]) };

  it("leaves nothing out for All with no text", () => {
    expect(buildFilter(base)).toBeNull();
    expect(buildFilter({ ...base, text: "  " })).toBeNull();
  });

  it("Unread keeps unread rooms that are not muted, and invitations", () => {
    expect(ids(buildFilter({ ...base, chip: "unread" }))).toEqual(["!unread", "!invite"]);
  });

  it("Favourites and People keep their kind only", () => {
    expect(ids(buildFilter({ ...base, chip: "favourites" }))).toEqual(["!fav"]);
    expect(ids(buildFilter({ ...base, chip: "people" }))).toEqual(["!dm"]);
  });

  it("is the chip and the text together", () => {
    expect(ids(buildFilter({ ...base, chip: "unread", text: "news" }))).toEqual(["!unread"]);
    expect(ids(buildFilter({ ...base, chip: "unread", text: "book" }))).toEqual(["!invite"]);
    expect(ids(buildFilter({ ...base, chip: "favourites", text: "news" }))).toEqual([]);
    expect(ids(buildFilter({ ...base, text: "MÀYA" }))).toEqual(["!dm"]);
  });

  it("always keeps the open room", () => {
    expect(ids(buildFilter({ ...base, chip: "unread", open: "!read" }))).toEqual(["!read", "!unread", "!invite"]);
    expect(ids(buildFilter({ ...base, text: "zzzz", open: "!fav" }))).toEqual(["!fav"]);
  });
});

describe("the text typed", () => {
  it("is forgotten with the account", () => {
    setListFilterText("abc");
    flush();
    expect(listFilterText()).toBe("abc");
    resetListFilter();
    flush();
    expect(listFilterText()).toBe("");
  });
});
