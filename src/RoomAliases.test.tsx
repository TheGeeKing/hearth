import { describe, expect, it } from "vitest";
import RoomAliasesSection, { addressHint } from "./RoomAliases";
import type { RoomAliases } from "./lib/api";
import { backend, callsTo, deferred } from "./test/backend";
import { $, $$, byText, click, mount, settle, type } from "./test/mount";

const aliases = (over: Partial<RoomAliases> = {}): RoomAliases => ({
  main: "#main:hs.org",
  local: ["#main:hs.org", "#second:hs.org"],
  other: ["#elsewhere:other.org"],
  server: "hs.org",
  can_set_main: true,
  ...over,
});

const listed = (host: HTMLElement) => $$(host, ".alias-list code").map((c) => c.textContent);

describe("RoomAliasesSection", () => {
  it("shows Loading until the aliases arrive, then lists them with the main one marked", async () => {
    const d = deferred<RoomAliases>();
    backend({ room_aliases: () => d.promise });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" />);
    await settle();
    expect(host.textContent).toContain("Loading…");
    d.resolve(aliases());
    await settle();
    expect(host.textContent).not.toContain("Loading…");
    expect(listed(host)).toEqual(["#main:hs.org", "#second:hs.org", "#elsewhere:other.org"]);
    expect($$(host, ".session-badge").map((b) => b.textContent)).toEqual(["Main"]);
    expect(callsTo("room_aliases")).toEqual([{ roomId: "!r:hs.org" }]);
  });

  it("only local addresses can be removed, and only non-main ones made main", async () => {
    backend({ room_aliases: aliases() });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" />);
    await settle();
    const rows = $$(host, ".alias-list li");
    const buttons = (li: Element) => $$(li, "button").map((b) => b.textContent);
    expect(buttons(rows[0])).toEqual(["Remove"]); // main, local
    expect(buttons(rows[1])).toEqual(["Make main", "Remove"]);
    expect(buttons(rows[2])).toEqual(["Make main"]); // hosted elsewhere
  });

  it("hides Make main without permission", async () => {
    backend({ room_aliases: aliases({ can_set_main: false }) });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" />);
    await settle();
    expect(byText(host, "Make main")).toBeUndefined();
  });

  it("shows the backend's new state after Make main, with no second fetch", async () => {
    backend({
      room_aliases: aliases(),
      set_main_alias: aliases({ main: "#second:hs.org" }),
    });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" />);
    await settle();
    // The first "Make main" button belongs to the #second row.
    await click($$(host, "button").find((b) => b.textContent === "Make main"));
    expect(callsTo("set_main_alias")).toEqual([{ roomId: "!r:hs.org", alias: "#second:hs.org" }]);
    const mainRow = $$(host, ".alias-list li").find((li) => li.querySelector(".session-badge"))!;
    expect(mainRow.querySelector("code")!.textContent).toBe("#second:hs.org");
    expect(callsTo("room_aliases")).toHaveLength(1);
  });

  it("adds an address: sends the typed name, clears the field, and lists the result", async () => {
    backend({
      room_aliases: aliases({ local: [], other: [], main: null }),
      add_room_alias: aliases({ local: ["#new:hs.org"], other: [], main: null }),
    });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" />);
    await settle();
    expect(host.textContent).toContain("This room has no address yet.");
    const input = $<HTMLInputElement>(host, "input")!;
    const add = byText(host, "Add", "button") as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await type(input, "new");
    expect(add.disabled).toBe(false);
    await click(add);
    expect(callsTo("add_room_alias")).toEqual([{ roomId: "!r:hs.org", name: "new" }]);
    expect(listed(host)).toEqual(["#new:hs.org"]);
    expect(input.value).toBe("");
    expect(host.textContent).toContain(":hs.org");
  });

  it("keeps the typed name and shows the error when adding fails", async () => {
    backend({
      room_aliases: aliases({ local: [], other: [], main: null }),
      add_room_alias: () => {
        throw "that address is taken";
      },
    });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" />);
    await settle();
    const input = $<HTMLInputElement>(host, "input")!;
    await type(input, "taken");
    await click(byText(host, "Add", "button"));
    expect($(host, ".error")!.textContent).toContain("that address is taken");
    expect(input.value).toBe("taken");
  });

  it("disables the buttons while a change is in flight", async () => {
    const d = deferred<RoomAliases>();
    backend({ room_aliases: aliases(), remove_room_alias: () => d.promise });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" />);
    await settle();
    const remove = byText(host, "Remove", "button") as HTMLButtonElement;
    remove.click();
    await settle();
    expect($$<HTMLButtonElement>(host, ".alias-list button").every((b) => b.disabled)).toBe(true);
    d.resolve(aliases({ local: ["#second:hs.org"], main: null }));
    await settle();
    expect(listed(host)).toEqual(["#second:hs.org", "#elsewhere:other.org"]);
    expect($$<HTMLButtonElement>(host, ".alias-list button").some((b) => b.disabled)).toBe(false);
  });
});

describe("what an address is worth", () => {
  type Rule = "invite" | "knock" | "restricted" | "knock_restricted" | "public" | "other";
  const hint = async (rule?: () => Rule, noun?: string) => {
    backend({ room_aliases: aliases() });
    const host = mount(() => <RoomAliasesSection roomId="!r:hs.org" rule={rule} noun={noun} />);
    await settle();
    return $$(host, ".muted.small").map((e) => e.textContent).join(" ");
  };

  it("says people can join with it only where anyone can", async () => {
    expect(await hint(() => "public")).toContain("People can join this room with an address.");
    expect(await hint(() => "public", "space")).toContain("People can join this space with an address.");
    for (const rule of ["invite", "knock", "restricted", "knock_restricted"] as const) {
      expect(await hint(() => rule), rule).not.toContain("People can join");
    }
  });

  it("says they also need an invitation, or can ask where the room is for asking", async () => {
    expect(await hint(() => "invite")).toContain("also need an invitation.");
    expect(await hint(() => "knock")).toContain("also need an invitation, or can ask to join");
    expect(await hint(() => "restricted")).toContain("Members of the chosen spaces can join");
    expect(await hint(() => "restricted")).toContain("Everyone else also needs an invitation.");
    expect(await hint(() => "knock_restricted")).toContain("Everyone else also needs an invitation, or can ask to join");
  });

  it("makes no claim about joining when the rule is unknown or could not be read", async () => {
    const failing = (): Rule => {
      throw "offline";
    };
    for (const text of [await hint(() => "other"), await hint(), await hint(failing)]) {
      expect(text).toContain("Changes here apply immediately.");
      expect(text).not.toMatch(/join|invitation/);
    }
  });

  it("describes the unknown case as the plain line", () => {
    expect(addressHint("invite", "room")).toMatch(/invitation/);
    expect(addressHint(undefined, "room")).toBe("Changes here apply immediately.");
  });
});
