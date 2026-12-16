import { beforeEach, describe, expect, it } from "vitest";
import { memberGroups } from "./memberGroups";
import { loadUserNotes, resetPeople } from "./people";
import { backend } from "../test/backend";
import { member } from "../test/fixtures";

const at = (name: string, level: number | null, membership: "joined" | "invited" = "joined") => ({
  ...member(`@${name.toLowerCase()}:hs.org`, name),
  power_level: level,
  membership,
});

beforeEach(() => resetPeople());

describe("memberGroups", () => {
  const people = [
    at("Zed", 0),
    at("amy", 50),
    at("Bob", 100),
    at("Cleo", null),
    at("dan", 0),
    at("Eve", 0, "invited"),
    at("Fay", 100, "invited"),
    at("Gus", -1),
    at("Hal", 75),
  ];

  it("groups by rank, invited apart, in this order, each sorted by name", () => {
    const groups = memberGroups(people, "");
    expect(groups.map((g) => [g.title, g.people.map((p) => p.display_name)])).toEqual([
      ["Admins", ["Bob", "Cleo"]],
      ["Moderators", ["amy", "Hal"]],
      ["Members", ["dan", "Gus", "Zed"]],
      ["Invited", ["Eve", "Fay"]],
    ]);
  });

  it("leaves out groups nobody is in", () => {
    expect(memberGroups([at("Zed", 0)], "").map((g) => g.title)).toEqual(["Members"]);
    expect(memberGroups([], "")).toEqual([]);
  });

  it("finds people by what they are called, by ID, by every word, and by the alias only we know", async () => {
    expect(memberGroups(people, "AM").flatMap((g) => g.people.map((p) => p.display_name))).toEqual(["amy"]);
    expect(memberGroups(people, "@bob").flatMap((g) => g.people.map((p) => p.display_name))).toEqual(["Bob"]);
    expect(memberGroups(people, "nobody")).toEqual([]);
    backend({ get_user_notes: { "@zed:hs.org": { alias: "Big Sister" } } });
    await loadUserNotes();
    expect(memberGroups(people, "sister").flatMap((g) => g.people.map((p) => p.user_id))).toEqual(["@zed:hs.org"]);
    // The group is where the rank puts them, not where the search does.
    expect(memberGroups(people, "sister")[0].title).toBe("Members");
  });

  it("sorts by the alias when there is one", async () => {
    backend({ get_user_notes: { "@zed:hs.org": { alias: "Aaron" } } });
    await loadUserNotes();
    const members = memberGroups(people, "").find((g) => g.key === "members")!;
    expect(members.people.map((p) => p.display_name)).toEqual(["Zed", "dan", "Gus"]);
  });
});
