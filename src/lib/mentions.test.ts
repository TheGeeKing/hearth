import { flush } from "solid-js";
import { beforeEach, describe, expect, it } from "vitest";
import { backend } from "../test/backend";
import type { RoomMember } from "./api";
import * as mentions from "./mentions";
import * as people from "./people";

const members: RoomMember[] = [
  { user_id: "@alice:hs.org", display_name: "Alice Liddell", avatar: null },
  { user_id: "@bob:hs.org", display_name: null, avatar: null },
  { user_id: "@carol:hs.org", display_name: "Carol", avatar: "mxc://x" },
];

// `people` holds module state (the private aliases): start each test clean.
async function load(aliases: Record<string, { alias?: string }> = {}) {
  backend({ get_user_notes: aliases });
  await people.loadUserNotes();
  return { people, mentions };
}

beforeEach(() => {
  people.resetPeople();
  mentions.clearMentionRequest();
  flush();
});

describe("tokenAt", () => {
  const { tokenAt } = mentions;

  it("finds the @word just before the caret", () => {
    expect(tokenAt("hi @al", 6)).toEqual({ start: 3, query: "al" });
    expect(tokenAt("@", 1)).toEqual({ start: 0, query: "" });
  });
  it("ignores an @ inside a word, such as an email address", () => {
    expect(tokenAt("bob@example", 11)).toBeNull();
  });
  it("only looks before the caret", () => {
    expect(tokenAt("hi @alice", 3)).toBeNull();
    expect(tokenAt("hi @alice", 6)).toEqual({ start: 3, query: "al" });
  });
  it("stops at whitespace", () => {
    expect(tokenAt("@alice hello", 12)).toBeNull();
  });
});

describe("matchMembers", () => {
  it("ranks prefix over word-start over substring, then alphabetically", async () => {
    const { mentions } = await load();
    const people: RoomMember[] = [
      { user_id: "@x1:hs.org", display_name: "Marcus", avatar: null }, // substring "ar"
      { user_id: "@x2:hs.org", display_name: "Arnold", avatar: null }, // prefix
      { user_id: "@x3:hs.org", display_name: "Big Arthur", avatar: null }, // word start
    ];
    expect(mentions.matchMembers(people, "ar", false).map((c) => c.label)).toEqual(["Arnold", "Big Arthur", "Marcus"]);
  });

  it("offers @room first only when allowed and matching", async () => {
    const { mentions } = await load();
    expect(mentions.matchMembers(members, "roo", true)[0].userId).toBeNull();
    expect(mentions.matchMembers(members, "roo", false)).toEqual([]);
    // "ro" is also inside "Carol": @room comes first, then real matches.
    expect(mentions.matchMembers(members, "ro", true).map((c) => c.userId)).toEqual([null, "@carol:hs.org"]);
  });

  it("falls back to the localpart and matches on the user id", async () => {
    const { mentions } = await load();
    const bob = mentions.matchMembers(members, "bob", false);
    expect(bob).toHaveLength(1);
    expect(bob[0]).toMatchObject({ userId: "@bob:hs.org", label: "bob", realName: "bob" });
    expect(mentions.matchMembers(members, "hs.org", false)).toHaveLength(3);
  });

  it("matches and shows the viewer's private alias", async () => {
    const { mentions } = await load({ "@alice:hs.org": { alias: "Boss" } });
    const hit = mentions.matchMembers(members, "bos", false);
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ label: "Boss", realName: "Alice Liddell", detail: "Alice Liddell · @alice:hs.org" });
  });

  it("caps the list", async () => {
    const { mentions } = await load();
    const many = Array.from({ length: 20 }, (_, i) => ({ user_id: `@u${i}:hs.org`, display_name: null, avatar: null }));
    expect(mentions.matchMembers(many, "", false)).toHaveLength(8);
    expect(mentions.matchMembers(many, "", false, 3)).toHaveLength(3);
  });
});

describe("finalizeMentions", () => {
  it("swaps a private alias for the real name before sending, and lists who is tagged", async () => {
    const { mentions } = await load();
    const r = mentions.finalizeMentions(
      "hey @Boss look",
      [{ userId: "@alice:hs.org", label: "Boss", realName: "Alice Liddell" }],
      false,
    );
    expect(r.body).toBe("hey @Alice Liddell look");
    expect(r.mentions).toEqual([{ user_id: "@alice:hs.org", text: "@Alice Liddell" }]);
    expect(r.body).not.toContain("Boss");
  });

  it("drops a chosen mention whose text was edited away", async () => {
    const { mentions } = await load();
    const r = mentions.finalizeMentions(
      "hey @Bo",
      [{ userId: "@alice:hs.org", label: "Boss", realName: "Alice" }],
      false,
    );
    expect(r.mentions).toEqual([]);
    expect(r.body).toBe("hey @Bo");
  });

  it("does not treat a longer name as the chosen one", async () => {
    const { mentions } = await load();
    const r = mentions.finalizeMentions(
      "@Alice2 hi",
      [{ userId: "@a:hs.org", label: "Alice", realName: "A" }],
      false,
    );
    expect(r.mentions).toEqual([]);
  });

  it("prefers the longest label and tags each person once", async () => {
    const { mentions } = await load();
    const r = mentions.finalizeMentions(
      "@Al and @Alice and @Alice again",
      [
        { userId: "@al:hs.org", label: "Al", realName: "AL" },
        { userId: "@alice:hs.org", label: "Alice", realName: "ALICE" },
      ],
      false,
    );
    expect(r.body).toBe("@AL and @ALICE and @ALICE again");
    expect(r.mentions.map((m) => m.user_id)).toEqual(["@al:hs.org", "@alice:hs.org"]);
  });

  it("escapes regex characters in labels", async () => {
    const { mentions } = await load();
    const r = mentions.finalizeMentions("hi @a.b(c)", [{ userId: "@x:hs.org", label: "a.b(c)", realName: "X" }], false);
    expect(r.body).toBe("hi @X");
  });

  it("flags @room only when allowed", async () => {
    const { mentions } = await load();
    expect(mentions.finalizeMentions("@room hi", [], true).room).toBe(true);
    expect(mentions.finalizeMentions("@room hi", [], false).room).toBe(false);
    expect(mentions.finalizeMentions("@rooms hi", [], true).room).toBe(false);
  });
});

describe("mention requests", () => {
  it("can be raised and cleared", async () => {
    const { mentions } = await load();
    expect(mentions.mentionRequest()).toBeNull();
    mentions.requestMention({ userId: "@a:x", label: "A", realName: "A" });
    flush();
    expect(mentions.mentionRequest()).toEqual({ userId: "@a:x", label: "A", realName: "A" });
    mentions.clearMentionRequest();
    flush();
    expect(mentions.mentionRequest()).toBeNull();
  });
});
