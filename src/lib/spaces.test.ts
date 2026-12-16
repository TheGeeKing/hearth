import { describe, expect, it } from "vitest";
import { spaceTree, topLevelSpaces, type SpaceNode } from "./spaces";
import { roomSummary } from "../test/fixtures";

const space = (id: string, children: string[] = [], over = {}) =>
  roomSummary({ room_id: id, name: id, is_space: true, children, ...over });
const room = (id: string) => roomSummary({ room_id: id, name: id });

/** The tree as nested text: a space, its rooms, then its sub-spaces. */
const shape = (node: SpaceNode | undefined): unknown =>
  node && [node.space.room_id, node.rooms.map((r) => r.room_id), node.children.map(shape)];

describe("spaceTree", () => {
  it("nests the spaces a space lists, with their own rooms", () => {
    const rooms = [space("!top", ["!a", "!sub"]), room("!a"), space("!sub", ["!b", "!deep"]), room("!b"), space("!deep", ["!c"]), room("!c")];
    expect(shape(spaceTree(rooms, "!top"))).toEqual(["!top", ["!a"], [["!sub", ["!b"], [["!deep", ["!c"], []]]]]]);
  });

  it("drops a space already on the path: two spaces listing each other", () => {
    const rooms = [space("!a", ["!b", "!x"]), space("!b", ["!a", "!y"]), room("!x"), room("!y")];
    expect(shape(spaceTree(rooms, "!a"))).toEqual(["!a", ["!x"], [["!b", ["!y"], []]]]);
    expect(shape(spaceTree(rooms, "!b"))).toEqual(["!b", ["!y"], [["!a", ["!x"], []]]]);
  });

  it("drops a space that lists itself", () => {
    const rooms = [space("!a", ["!a", "!x"]), room("!x")];
    expect(shape(spaceTree(rooms, "!a"))).toEqual(["!a", ["!x"], []]);
  });

  it("shows a sub-space under each of its two parents", () => {
    const rooms = [space("!top", ["!p1", "!p2"]), space("!p1", ["!shared"]), space("!p2", ["!shared"]), space("!shared", ["!r"]), room("!r")];
    expect(shape(spaceTree(rooms, "!top"))).toEqual([
      "!top",
      [],
      [
        ["!p1", [], [["!shared", ["!r"], []]]],
        ["!p2", [], [["!shared", ["!r"], []]]],
      ],
    ]);
  });

  it("lists a room in two spaces under both, and once per space", () => {
    const rooms = [space("!a", ["!r", "!r"]), space("!b", ["!r"]), room("!r")];
    expect(shape(spaceTree(rooms, "!a"))).toEqual(["!a", ["!r"], []]);
    expect(shape(spaceTree(rooms, "!b"))).toEqual(["!b", ["!r"], []]);
  });

  it("only knows what the room list has, and sub-spaces we are not in yet are rows", () => {
    const rooms = [
      space("!a", ["!gone", "!inv", "!asked", "!x"]),
      space("!inv", [], { is_invite: true }),
      space("!asked", [], { is_knocked: true }),
      room("!x"),
    ];
    expect(shape(spaceTree(rooms, "!a"))).toEqual(["!a", ["!inv", "!asked", "!x"], []]);
    expect(spaceTree(rooms, "!x")).toBeUndefined();
  });
});

describe("topLevelSpaces", () => {
  const ids = (rooms: ReturnType<typeof space>[]) => topLevelSpaces(rooms).map((s) => s.room_id);

  it("leaves out the spaces another joined space lists", () => {
    expect(ids([space("!a", ["!b"]), space("!b"), space("!c")])).toEqual(["!a", "!c"]);
  });

  it("does not count an invitation as a parent, nor list one", () => {
    expect(ids([space("!a", ["!b"], { is_invite: true }), space("!b")])).toEqual(["!b"]);
  });

  it("does not list a space we only asked to join", () => {
    expect(ids([space("!a", [], { is_knocked: true }), space("!b")])).toEqual(["!b"]);
  });

  it("keeps the smallest ID of spaces that only list each other", () => {
    expect(ids([space("!b", ["!a"]), space("!a", ["!b"])])).toEqual(["!a"]);
  });

  it("keeps a space that lists itself", () => {
    expect(ids([space("!a", ["!a"])])).toEqual(["!a"]);
  });

  it("keeps a loop reachable from above, and a separate loop apart", () => {
    const rooms = [space("!top", ["!l1"]), space("!l1", ["!l2"]), space("!l2", ["!l1"]), space("!x", ["!y"]), space("!y", ["!x"])];
    expect(ids(rooms)).toEqual(["!top", "!x"]);
  });
});
