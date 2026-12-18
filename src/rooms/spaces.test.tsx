import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetToasts, toasts } from "../lib/toast";
import { backend, callsTo } from "../test/backend";
import { roomSummary } from "../test/fixtures";
import { $, $$, byText, click, mount, settle, type } from "../test/mount";
import { AddRoomsDialog } from "./AddRooms";
import { InviteView } from "./InviteView";
import { LeaveRoomDialog } from "./Leave";
import { NewRoomDialog } from "./NewRoom";
import { NewSpaceDialog } from "./NewSpace";

const garden = roomSummary({ room_id: "!garden:x", name: "Garden Club", is_space: true, children: ["!in:x"] });
const attic = roomSummary({ room_id: "!attic:x", name: "Attic", is_space: true });
const inside = roomSummary({ room_id: "!in:x", name: "Already in" });
const free = roomSummary({ room_id: "!free:x", name: "Free room" });
const other = roomSummary({ room_id: "!other:x", name: "Another" });
const chat = roomSummary({ room_id: "!dm:x", name: "Maya", is_dm: true, dm_user: "@maya:x" });
const all = [garden, attic, inside, free, other, chat];

const button = (el: Element, text: string | RegExp) =>
  $$(el, "button").find((b) => (typeof text === "string" ? b.textContent?.trim() === text : text.test(b.textContent ?? "")));
const radio = (el: Element, text: string) => $$(el, "[role=radio]").find((r) => r.textContent?.includes(text))!;
const box = (el: Element, name: string) =>
  $$<HTMLInputElement>(el, "input[type=checkbox]").find((c) => c.closest("label")?.textContent?.includes(name))!;
const tick = async (el: Element, name: string) => click(box(el, name));
const said = (r: Element) => $$(r, ".room-name, .muted").map((e) => e.textContent).join("");
const dialog = () => $(document.body, "[role=dialog]")!;

const INFO = { can_invite: true, can_be_dm: false, verified: false, ignored: false, spaces: [] };

afterEach(() => resetToasts());

describe("a new room", () => {
  beforeEach(() =>
    backend({
      room_menu_info: ({ roomId }: Record<string, unknown>) => ({ ...INFO, can_edit_space: roomId === "!garden:x" }),
      create_room: { room_id: "!new:x", warning: null },
    }),
  );

  it("starts in the current space, for its members, and asks for the space and the access", async () => {
    const onOpened = vi.fn();
    mount(() => <NewRoomDialog space={garden} rooms={all} onClose={() => {}} onOpened={onOpened} />);
    await settle();
    const select = $<HTMLSelectElement>(dialog(), "select")!;
    // Only a space we may change is offered, and the one it started in is chosen.
    expect($$(select, "option").map((o) => o.textContent)).toEqual(["No space", "Garden Club"]);
    expect(select.value).toBe("!garden:x");
    expect(radio(dialog(), "Members of Garden Club").getAttribute("aria-checked")).toBe("true");
    await type($(dialog(), "input[aria-label='Room name']"), "Seeds");
    await click(button(dialog(), "Create room"));
    expect(callsTo("create_room")).toEqual([
      {
        name: "Seeds",
        topic: null,
        public: false,
        encrypted: true,
        placement: { space_id: "!garden:x", access: "space", address: null, ask_to_join: false },
      },
    ]);
    expect(onOpened).toHaveBeenCalledWith("!new:x");
  });

  it("makes a video room when asked to", async () => {
    mount(() => <NewRoomDialog space={garden} rooms={all} video onClose={() => {}} onOpened={() => {}} />);
    await settle();
    expect(dialog().textContent).toContain("New video room");
    await type($(dialog(), "input[aria-label='Room name']"), "Hangout");
    await click(button(dialog(), "Create video room"));
    expect(callsTo("create_room")[0]).toMatchObject({ name: "Hangout", video: true });
  });

  it("sends invite-only with the right to ask, and a public room with its address and no encryption", async () => {
    mount(() => <NewRoomDialog rooms={all} onClose={() => {}} onOpened={() => {}} />);
    await settle();
    // No space: the members' choice is not there.
    expect(radio(dialog(), "Members of")).toBeUndefined();
    await type($(dialog(), "input[aria-label='Room name']"), "Seeds");
    await tick(dialog(), "People can ask to join");
    await click(button(dialog(), "Create room"));
    expect(callsTo("create_room")[0]).toMatchObject({
      placement: { space_id: null, access: "invite", ask_to_join: true },
    });

    await click(radio(dialog(), "Anyone"));
    expect(box(dialog(), "End-to-end").checked).toBe(false);
    expect(byText(dialog(), "People can ask to join", "label")).toBeUndefined();
    await type($(dialog(), "input[aria-label='Address']"), "seeds");
    await click(button(dialog(), "Create room"));
    expect(callsTo("create_room")[1]).toMatchObject({
      public: true,
      encrypted: false,
      placement: { space_id: null, access: "public", address: "seeds", ask_to_join: false },
    });
  });

  it("opens the room and says so when it could not be added to its space", async () => {
    backend({ create_room: { room_id: "!new:x", warning: "The room was created, but it could not be added" } });
    const onOpened = vi.fn();
    mount(() => <NewRoomDialog space={garden} rooms={all} onClose={() => {}} onOpened={onOpened} />);
    await settle();
    await type($(dialog(), "input[aria-label='Room name']"), "Seeds");
    await click(button(dialog(), "Create room"));
    expect(callsTo("create_room")).toHaveLength(1);
    expect(toasts().map((t) => t.text)).toEqual(["The room was created, but it could not be added"]);
    expect(onOpened).toHaveBeenCalledWith("!new:x");
  });

  it("falls back to no space when the space it started in turns out not to be ours to change", async () => {
    mount(() => <NewRoomDialog space={attic} rooms={all} onClose={() => {}} onOpened={() => {}} />);
    await settle();
    expect($<HTMLSelectElement>(dialog(), "select")!.value).toBe("");
    expect(radio(dialog(), "Members of")).toBeUndefined();
  });
});

describe("a new space", () => {
  beforeEach(() =>
    backend({
      create_space: { room_id: "!space:x", warning: null },
      set_space_child: undefined,
    }),
  );

  it("is made, then rooms are added to it, then its home opens", async () => {
    const onOpened = vi.fn();
    mount(() => <NewSpaceDialog rooms={all} onClose={() => {}} onOpened={onOpened} />);
    await type($(dialog(), "input[aria-label='Space name']"), "Allotments");
    await click(radio(dialog(), "Public"));
    await click(button(dialog(), "Create space"));
    expect(callsTo("create_space")).toEqual([{ name: "Allotments", topic: null, public: true, parentId: null }]);
    // Second step: our rooms, not the conversations or the spaces.
    expect($$(dialog(), ".add-room").map(said)).toEqual(["Already in", "Another", "Free room"]);
    await tick(dialog(), "Free room");
    await tick(dialog(), "Another");
    await click(button(dialog(), "Add 2 rooms"));
    expect(callsTo("set_space_child")).toEqual([
      { spaceId: "!space:x", roomId: "!other:x", inside: true },
      { spaceId: "!space:x", roomId: "!free:x", inside: true },
    ]);
    expect(onOpened).toHaveBeenCalledWith("!space:x");
  });

  it("can skip the rooms, and lists a failure with its reason and a retry", async () => {
    const onOpened = vi.fn();
    mount(() => <NewSpaceDialog rooms={all} onClose={() => {}} onOpened={onOpened} />);
    await type($(dialog(), "input[aria-label='Space name']"), "Allotments");
    await click(button(dialog(), "Create space"));
    backend({
      set_space_child: ({ roomId }: Record<string, unknown>) =>
        roomId === "!free:x" ? Promise.reject("not allowed") : undefined,
    });
    await tick(dialog(), "Free room");
    await tick(dialog(), "Another");
    await click(button(dialog(), "Add 2 rooms"));
    expect(onOpened).not.toHaveBeenCalled();
    expect($(dialog(), ".invite-problems")!.textContent).toBe("Free room: not allowed");
    // Only the failed one is left ticked, and nothing already added is offered again.
    expect($$(dialog(), ".add-room").map(said)).toEqual(["Already in", "Free room"]);
    backend({ set_space_child: undefined });
    await click(button(dialog(), "Try again"));
    expect(callsTo("set_space_child").slice(2)).toEqual([{ spaceId: "!space:x", roomId: "!free:x", inside: true }]);
    expect(onOpened).toHaveBeenCalledWith("!space:x");
  });

  it("opens the home on Skip, with the space already made", async () => {
    const onOpened = vi.fn();
    mount(() => <NewSpaceDialog parent={garden} rooms={all} onClose={() => {}} onOpened={onOpened} />);
    await type($(dialog(), "input[aria-label='Space name']"), "Sub");
    await click(button(dialog(), "Create space"));
    expect(callsTo("create_space")[0]).toMatchObject({ parentId: "!garden:x" });
    await click(button(dialog(), "Skip"));
    expect(callsTo("set_space_child")).toEqual([]);
    expect(onOpened).toHaveBeenCalledWith("!space:x");
  });
});

describe("adding rooms to a space that exists", () => {
  it("leaves out the rooms already in, the conversations and the spaces", async () => {
    backend({ set_space_child: undefined });
    const onClose = vi.fn();
    mount(() => <AddRoomsDialog space={garden} rooms={all} onClose={onClose} />);
    expect($$(dialog(), ".add-room").map(said)).toEqual(["Another", "Free room"]);
    await type($(dialog(), "input[type=search]"), "free");
    expect($$(dialog(), ".add-room").map(said)).toEqual(["Free room"]);
    await tick(dialog(), "Free room");
    await click(button(dialog(), "Add 1 room"));
    expect(callsTo("set_space_child")).toEqual([{ spaceId: "!garden:x", roomId: "!free:x", inside: true }]);
    expect(onClose).toHaveBeenCalled();
  });
});

describe("leaving a space", () => {
  const PREVIEW = {
    rooms: [
      { room_id: "!one:x", name: "One", avatar: null, is_space: false, is_dm: false, last_owner: false },
      { room_id: "!two:x", name: "Two", avatar: null, is_space: false, is_dm: false, last_owner: true },
      { room_id: "!dm:x", name: "Maya", avatar: null, is_space: false, is_dm: true, last_owner: false },
      { room_id: "!sub:x", name: "Sub", avatar: null, is_space: true, is_dm: false, last_owner: false },
    ],
    space_last_owner: false,
  };
  beforeEach(() => backend({ leave_space_preview: PREVIEW, leave_space: [] }));

  async function open(onLeft = vi.fn()) {
    mount(() => <LeaveRoomDialog room={garden} rooms={all} onClose={() => {}} onLeft={onLeft} />);
    await settle();
    return onLeft;
  }

  it("leaves none of its rooms by default", async () => {
    const onLeft = await open();
    expect(radio(dialog(), "Don't leave its rooms").getAttribute("aria-checked")).toBe("true");
    await click(button(dialog(), "Leave space"));
    expect(callsTo("leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: [] }]);
    expect(onLeft).toHaveBeenCalled();
  });

  it("leaves all its rooms, but not a conversation or a room where we are the only admin", async () => {
    await open();
    await click(radio(dialog(), "Leave all its rooms"));
    expect($$(dialog(), ".add-room").map(said)).toEqual([
      "One",
      "TwoYou're the only admin",
      "MayaConversation",
      "Sub",
    ]);
    expect($$<HTMLInputElement>(dialog(), ".add-room input").map((c) => c.checked)).toEqual([true, false, false, true]);
    await click(button(dialog(), "Leave space and 2 rooms"));
    expect(callsTo("leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: ["!one:x", "!sub:x"] }]);
  });

  it("leaves the rooms that were chosen", async () => {
    await open();
    await click(radio(dialog(), "Choose"));
    expect(button(dialog(), "Leave space")).toBeTruthy();
    await tick(dialog(), "Two");
    await tick(dialog(), "Maya");
    expect(button(dialog(), "Leave space and 2 rooms")).toBeTruthy();
    await click(button(dialog(), "Leave space and 2 rooms"));
    expect(callsTo("leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: ["!two:x", "!dm:x"] }]);
  });

  it("warns the last admin of the space", async () => {
    backend({ leave_space_preview: { ...PREVIEW, space_last_owner: true } });
    await open();
    expect(dialog().textContent).toContain("You are the only admin of this space");
  });

  it("keeps the failures in the window, which says the space was left", async () => {
    backend({ leave_space: [{ room_id: "!one:x", error: "offline" }] });
    const onLeft = await open();
    await click(radio(dialog(), "Leave all its rooms"));
    await click(button(dialog(), /^Leave space and/));
    expect(onLeft).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain("You left Garden Club, but some of its rooms could not be left");
    expect(dialog().textContent).toContain("One: offline");
    await click(button(dialog(), "Close"));
    expect(onLeft).toHaveBeenCalled();
  });

  it("does not say the space was left when the space itself failed", async () => {
    backend({ leave_space: [{ room_id: "!garden:x", error: "forbidden" }] });
    const onLeft = await open();
    await click(button(dialog(), "Leave space"));
    expect(dialog().textContent).toContain("Could not leave Garden Club");
    expect(dialog().textContent).toContain("Garden Club: forbidden");
    expect(dialog().textContent).not.toContain("You left");
    expect(onLeft).not.toHaveBeenCalled();
  });

  it("tries again only what is left to leave", async () => {
    const first = [{ room_id: "!one:x", error: "offline" }, { room_id: "!garden:x", error: "offline" }];
    backend({ leave_space: first });
    const onLeft = await open();
    await click(radio(dialog(), "Leave all its rooms"));
    await click(button(dialog(), /^Leave space and/));
    backend({ leave_space: [] });
    await click(button(dialog(), "Try again"));
    // The other room went the first time: asking again would be refused.
    expect(callsTo("leave_space").slice(-1)).toEqual([{ spaceId: "!garden:x", roomIds: ["!one:x"] }]);
    expect(onLeft).toHaveBeenCalled();
  });

  it("can still be left when its rooms can't be listed", async () => {
    backend({ leave_space_preview: () => Promise.reject("no graph") });
    await open();
    expect(dialog().textContent).toContain("Could not list its rooms: no graph");
    await click(button(dialog(), "Leave space"));
    expect(callsTo("leave_space")).toEqual([{ spaceId: "!garden:x", roomIds: [] }]);
  });
});

describe("an invitation to a space", () => {
  const invite = roomSummary({ room_id: "!inv:x", name: "Allotments", is_space: true, is_invite: true });
  beforeEach(() => backend({ invite_details: { inviter_id: "@amy:x", inviter_name: "Amy", is_dm: false } }));

  it("says space, not room, and opens the home after accepting", async () => {
    backend({ accept_invite: undefined });
    const onAccepted = vi.fn();
    const host = mount(() => <InviteView room={invite} onDeclined={() => {}} onAccepted={onAccepted} />);
    await settle();
    expect(host.textContent).toContain("invited you to join this space.");
    await click(byText(host, "Accept", "button"));
    expect(onAccepted).toHaveBeenCalledWith(invite);
  });

  it("stays on the invitation when accepting fails", async () => {
    backend({ accept_invite: () => Promise.reject("gone") });
    const onAccepted = vi.fn();
    const host = mount(() => <InviteView room={invite} onDeclined={() => {}} onAccepted={onAccepted} />);
    await settle();
    await click(byText(host, "Accept", "button"));
    expect(onAccepted).not.toHaveBeenCalled();
    expect(host.textContent).toContain("gone");
  });
});
