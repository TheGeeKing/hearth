import { createStore } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SpaceHome from "./SpaceHome";
import type { SpaceChild } from "./lib/api";
import { closeDialog, openedDialog } from "./lib/dialogs";
import { resetToasts } from "./lib/toast";
import { backend, callsTo, deferred } from "./test/backend";
import { roomSummary } from "./test/fixtures";
import { $, $$, click, mount, settle, type } from "./test/mount";

const garden = roomSummary({
  room_id: "!garden:x",
  name: "Garden Club",
  is_space: true,
  topic: "Plants, see https://example.org/plants.",
  member_count: 12,
  children: ["!a:x"],
});

const child = (over: Partial<SpaceChild> & { room_id: string }): SpaceChild => ({
  name: over.room_id,
  topic: null,
  avatar: null,
  members: 3,
  is_space: false,
  children_count: 0,
  suggested: false,
  state: null,
  access: "open",
  ...over,
});

const PAGE_1 = [
  child({ room_id: "!joined:x", name: "Allotments", topic: "Dig dig", state: "joined", suggested: true }),
  child({ room_id: "!open:x", name: "Bees", access: "open" }),
  child({ room_id: "!ask:x", name: "Compost", access: "ask" }),
  child({ room_id: "!shut:x", name: "Drainage", access: "closed" }),
  child({ room_id: "!inv:x", name: "Evening walks", state: "invited", access: "closed" }),
  child({ room_id: "!req:x", name: "Fences", state: "knocked", access: "ask" }),
  child({ room_id: "!sub:x", name: "Greenhouse", is_space: true, state: "joined", children_count: 4 }),
];

function setup(rooms = [garden]) {
  const onOpenRoom = vi.fn();
  const onOpenSpace = vi.fn();
  const host = mount(() => <SpaceHome space={garden} rooms={rooms} onOpenRoom={onOpenRoom} onOpenSpace={onOpenSpace} />);
  return { host, onOpenRoom, onOpenSpace };
}

const row = (host: HTMLElement, name: string) => $$(host, ".space-room").find((r) => r.textContent?.includes(name))!;
const button = (el: Element, text: string) => $$(el, "button").find((b) => b.textContent?.trim() === text);
const rights = { can_invite: true, can_edit_space: true, can_be_dm: false, spaces: [], verified: false, ignored: false };

beforeEach(() => backend({ room_menu_info: rights, space_home: { rooms: PAGE_1, end_reached: true } }));
afterEach(() => {
  closeDialog();
  resetToasts();
});

describe("the home of a space", () => {
  it("shows the space, then every room it lists with the one button that fits it", async () => {
    const { host } = setup();
    await settle();
    expect($(host, "h2")!.textContent).toBe("Garden Club");
    expect(host.textContent).toContain("12 members");
    // The topic's link is a link; nothing else in it is markup.
    expect($(host, ".space-home-topic a")!.getAttribute("href")).toBe("https://example.org/plants");
    expect(callsTo("space_home")).toEqual([{ spaceId: "!garden:x", more: false }]);

    expect(button(row(host, "Allotments"), "Open")).toBeTruthy();
    expect(row(host, "Allotments").textContent).toContain("Suggested");
    expect(row(host, "Allotments").textContent).toContain("Dig dig");
    expect(button(row(host, "Bees"), "Join")).toBeTruthy();
    expect(button(row(host, "Compost"), "Ask to join")).toBeTruthy();
    expect(row(host, "Drainage").textContent).toContain("Invite only");
    expect($$(row(host, "Drainage"), "button").map((b) => b.textContent!.trim())).toEqual(["Remove"]);
    expect(button(row(host, "Evening walks"), "View invitation")).toBeTruthy();
    expect(button(row(host, "Fences"), "Requested")!.hasAttribute("disabled")).toBe(true);
    expect(row(host, "Greenhouse").textContent).toContain("Space · 4 rooms");
  });

  it("shows what another server says as text, never as markup", async () => {
    backend({
      space_home: { rooms: [child({ room_id: "!x:x", name: "<img src=x onerror=alert(1)>", topic: "<b>bold</b>" })], end_reached: true },
    });
    const { host } = setup();
    await settle();
    expect($$(host, ".space-rooms img, .space-rooms b")).toHaveLength(0);
    expect(row(host, "<img").textContent).toContain("<b>bold</b>");
  });

  it("opens a room, a space's own home, and an invitation", async () => {
    const { host, onOpenRoom, onOpenSpace } = setup();
    await settle();
    await click(button(row(host, "Allotments"), "Open"));
    expect(onOpenRoom).toHaveBeenCalledWith("!joined:x");
    await click(button(row(host, "Greenhouse"), "Open"));
    expect(onOpenSpace).toHaveBeenCalledWith("!sub:x");
    await click(button(row(host, "Evening walks"), "View invitation"));
    expect(onOpenRoom).toHaveBeenLastCalledWith("!inv:x");
  });

  it("joins from the row: it becomes Open at once, and the page is not loaded again", async () => {
    backend({ join_space_child: "!open:x" });
    const { host } = setup();
    await settle();
    await click(button(row(host, "Bees"), "Join"));
    expect(callsTo("join_space_child")).toEqual([{ spaceId: "!garden:x", roomId: "!open:x" }]);
    expect(button(row(host, "Bees"), "Open")).toBeTruthy();
    expect(callsTo("space_home")).toHaveLength(1);
  });

  it("asks to join with an optional reason", async () => {
    backend({ knock_space_child: "!ask:x" });
    const { host } = setup();
    await settle();
    await click(button(row(host, "Compost"), "Ask to join"));
    await type($(host, "input[aria-label='Why you\\'d like to join']"), "  I grow tomatoes ");
    await click(button(row(host, "Compost"), "Send request"));
    expect(callsTo("knock_space_child")).toEqual([{ spaceId: "!garden:x", roomId: "!ask:x", reason: "I grow tomatoes" }]);
    expect(button(row(host, "Compost"), "Requested")!.hasAttribute("disabled")).toBe(true);
  });

  it("says why a join failed and leaves the row as it was", async () => {
    backend({ join_space_child: () => Promise.reject("Could not join: forbidden") });
    const { host } = setup();
    await settle();
    await click(button(row(host, "Bees"), "Join"));
    expect(host.textContent).toContain("Could not join: forbidden");
    expect(button(row(host, "Bees"), "Join")).toBeTruthy();
  });

  it("searches what is loaded, by name and topic, and says when nothing matches", async () => {
    const { host } = setup();
    await settle();
    const search = $(host, "input[type=search]");
    await type(search, "dig");
    expect($$(host, ".space-room").map((r) => $(r, "strong")!.textContent)).toEqual(["AllotmentsSuggested"]);
    await type(search, "zzz");
    expect(host.textContent).toContain('No room matches "zzz".');
    expect(callsTo("space_home")).toHaveLength(1);
  });

  it("loads more while the server has more, and keeps what it had", async () => {
    let page = 0;
    backend({
      space_home: ({ more }: Record<string, unknown>) => {
        page += 1;
        return more
          ? { rooms: [...PAGE_1.slice(0, 2), child({ room_id: "!late:x", name: "Late arrival" })], end_reached: true }
          : { rooms: PAGE_1.slice(0, 2), end_reached: false };
      },
    });
    const { host } = setup();
    await settle();
    expect($$(host, ".space-room")).toHaveLength(2);
    await click(button(host, "Load more"));
    expect(callsTo("space_home")).toEqual([
      { spaceId: "!garden:x", more: false },
      { spaceId: "!garden:x", more: true },
    ]);
    expect($$(host, ".space-room")).toHaveLength(3);
    expect(button(host, "Load more")).toBeUndefined();
    expect(page).toBe(2);
  });

  it("says when the space lists nothing", async () => {
    backend({ space_home: { rooms: [], end_reached: true } });
    const { host } = setup();
    await settle();
    expect(host.textContent).toContain("Nothing is in this space yet.");
  });

  it("says why it could not load, and tries again", async () => {
    backend({ space_home: () => Promise.reject("offline") });
    const { host } = setup();
    await settle();
    expect(host.textContent).toContain("Could not load the rooms of this space: offline");
    backend({ space_home: { rooms: PAGE_1, end_reached: true } });
    await click(button(host, "Try again"));
    expect($$(host, ".space-room")).toHaveLength(PAGE_1.length);
    expect(host.textContent).not.toContain("offline");
  });

  it("ignores a page that was replaced meanwhile, without calling it an error", async () => {
    backend({ space_home: () => Promise.reject("This list was replaced. Open the space again.") });
    const { host } = setup();
    await settle();
    expect($(host, "[role=alert]")).toBeNull();
  });

  it("only offers Invite, Add and Remove to who may", async () => {
    backend({ room_menu_info: { ...rights, can_invite: false, can_edit_space: false } });
    const { host } = setup();
    await settle();
    expect(button(host, "Invite")).toBeUndefined();
    expect(button(host, "Add")).toBeUndefined();
    expect($$(host, "button").some((b) => b.textContent?.trim() === "Remove")).toBe(false);
    expect(button(host, "Settings")).toBeTruthy();
  });

  it("opens the windows of the header", async () => {
    const { host } = setup();
    await settle();
    await click(button(host, "Invite"));
    expect(openedDialog()).toEqual({ kind: "invite", roomId: "!garden:x" });
    await click(button(host, "Settings"));
    expect(openedDialog()).toEqual({ kind: "settings", roomId: "!garden:x" });
  });

  it("removes a room only after asking, and says the room itself stays", async () => {
    backend({ remove_space_child: undefined });
    const { host } = setup();
    await settle();
    await click(button(row(host, "Drainage"), "Remove"));
    expect(callsTo("remove_space_child")).toEqual([]);
    const dialog = $(document.body, "[role=dialog]")!;
    expect(dialog.textContent).toContain("The room itself stays as it is");
    await click(button(dialog, "Remove from this space"));
    expect(callsTo("remove_space_child")).toEqual([{ spaceId: "!garden:x", roomId: "!shut:x" }]);
    expect($$(host, ".space-room").some((r) => r.textContent!.includes("Drainage"))).toBe(false);
  });

  it("loads again when what the space lists changes, and drops an answer that was overtaken", async () => {
    const slow = deferred<{ rooms: SpaceChild[]; end_reached: boolean }>();
    let calls = 0;
    backend({
      space_home: () =>
        ++calls === 1 ? slow.promise : { rooms: [child({ room_id: "!new:x", name: "Newer" })], end_reached: true },
    });
    const [space, setSpace] = createStore({ ...garden });
    const host = mount(() => <SpaceHome space={space} rooms={[garden]} onOpenRoom={() => {}} onOpenSpace={() => {}} />);
    await settle();
    setSpace((s) => {
      s.children = ["!a:x", "!b:x"];
    });
    await settle();
    expect(callsTo("space_home")).toHaveLength(2);
    expect(host.textContent).toContain("Newer");
    slow.resolve({ rooms: [child({ room_id: "!old:x", name: "Older" })], end_reached: true });
    await settle();
    expect(host.textContent).toContain("Newer");
    expect(host.textContent).not.toContain("Older");
  });
});
