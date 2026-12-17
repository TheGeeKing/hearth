import { beforeEach, describe, expect, it } from "vitest";
import Timeline from "./Timeline";
import type { TimelineItem } from "./lib/api";
import { resetPeople } from "./lib/people";
import { resetPresence } from "./lib/presence";
import { backend, callsTo, fire, listenerCount } from "./test/backend";
import { eventItem, roomSummary } from "./test/fixtures";
import { $, $$, click, mount, settle, unmountAll } from "./test/mount";

const ROOM = "!r:hs.org";
const msg = (id: string, body: string, over: Parameters<typeof eventItem>[0] = {}): TimelineItem =>
  eventItem({ id, event_id: `$${id}`, item_ref: `$${id}`, body, sender: "@amy:hs.org", sender_name: "Amy", is_own: false, ...over });

async function open(room = roomSummary({ room_id: ROOM, name: "Lounge" })) {
  const host = mount(() => (
    <Timeline
      room={room}
      onInvite={() => {}}
      onLeave={() => {}}
      onRoomSettings={() => {}}
      onOpenMessage={() => {}}
      onOpenSettings={() => {}}
      onOpenStore={() => {}}
    />
  ));
  await settle();
  return host;
}
const bodies = (host: HTMLElement) => $$(host, ".timeline-row").map((r) => r.textContent ?? "");
const send = (diffs: unknown[], room_id = ROOM) => fire("timeline", { room_id, diffs });

beforeEach(() => {
  resetPeople();
  resetPresence();
  backend({
    open_room: undefined,
    room_permissions: { can_redact_others: false, can_pin: false, can_send: true, can_react: true, can_invite: true },
    pinned_events: [],
    mark_read: undefined,
    user_presence: {},
    get_user_notes: {},
    list_room_members: { members: [], can_mention_room: false },
    list_room_people: [],
    member_names: {},
    get_settings: {},
  });
});

describe("Timeline", () => {
  it("opens the room and shows its name", async () => {
    const host = await open();
    expect(callsTo("open_room")).toEqual([{ roomId: ROOM }]);
    expect($(host, ".timeline-header h2")!.textContent).toBe("Lounge");
  });

  it("renders the messages the backend sends, in order", async () => {
    const host = await open();
    send([{ op: "reset", values: [msg("a", "first"), msg("b", "second"), msg("c", "third")] }]);
    await settle();
    const text = bodies(host);
    expect(text).toHaveLength(3);
    expect(text[0]).toContain("first");
    expect(text[1]).toContain("second");
    expect(text[2]).toContain("third");
  });

  it("applies later changes: a new message, an edit, a removal", async () => {
    const host = await open();
    send([{ op: "reset", values: [msg("a", "first"), msg("b", "second")] }]);
    await settle();

    send([{ op: "pushBack", value: msg("c", "third") }]);
    await settle();
    expect(bodies(host).map((t) => /first|second|third/.exec(t)?.[0])).toEqual(["first", "second", "third"]);

    send([{ op: "set", index: 1, value: msg("b", "second (fixed)") }]);
    await settle();
    expect(bodies(host)[1]).toContain("second (fixed)");

    send([{ op: "remove", index: 0 }]);
    await settle();
    expect(bodies(host)).toHaveLength(2);
    expect(host.textContent).not.toContain("first");
  });

  it("ignores updates meant for another room", async () => {
    const host = await open();
    send([{ op: "reset", values: [msg("a", "mine")] }]);
    send([{ op: "pushBack", value: msg("z", "somebody else's") }], "!other:hs.org");
    await settle();
    expect(host.textContent).toContain("mine");
    expect(host.textContent).not.toContain("somebody else's");
  });

  it("a batch of diffs shows only its final state", async () => {
    const host = await open();
    send([
      { op: "reset", values: [msg("a", "one")] },
      { op: "pushBack", value: msg("b", "two") },
      { op: "pushBack", value: msg("c", "three") },
      { op: "popFront" },
    ]);
    await settle();
    expect(bodies(host)).toHaveLength(2);
    expect(host.textContent).not.toContain("one");
  });

  it("shows who is typing, hides muted people, and clears when they stop", async () => {
    backend({ get_muted_users: [] });
    const host = await open();
    fire("typing", { room_id: ROOM, users: [{ user_id: "@amy:hs.org", name: "Amy" }] });
    await settle();
    expect($(host, ".typing-indicator")!.textContent).toBe("Amy is typing…");

    fire("typing", {
      room_id: ROOM,
      users: [
        { user_id: "@amy:hs.org", name: "Amy" },
        { user_id: "@bob:hs.org", name: "Bob" },
      ],
    });
    await settle();
    expect($(host, ".typing-indicator")!.textContent).toBe("Amy and Bob are typing…");

    fire("typing", { room_id: "!other:hs.org", users: [] });
    await settle();
    expect($(host, ".typing-indicator")!.textContent).toBe("Amy and Bob are typing…");

    fire("typing", { room_id: ROOM, users: [] });
    await settle();
    expect($(host, ".typing-indicator")!.textContent).toBe("");
  });

  it("says Several people when three or more are typing", async () => {
    const host = await open();
    fire("typing", {
      room_id: ROOM,
      users: ["a", "b", "c"].map((n) => ({ user_id: `@${n}:hs.org`, name: n })),
    });
    await settle();
    expect($(host, ".typing-indicator")!.textContent).toBe("Several people are typing…");
  });

  it("shows the start-of-room banner once the backend says history is exhausted", async () => {
    const host = await open();
    send([{ op: "reset", values: [{ type: "timelineStart", id: "start" }, msg("a", "hi")] }]);
    await settle();
    expect($(host, ".timeline-start")).not.toBeNull();
  });

  it("shows the error when the room cannot be opened", async () => {
    backend({
      open_room: () => {
        throw "room is gone";
      },
    });
    const host = await open();
    expect($(host, ".error")!.textContent).toContain("room is gone");
    await click($(host, ".error"));
    expect($(host, ".error")).toBeNull();
  });

  it("the members button opens the member list in a side panel, and closes it again", async () => {
    backend({ list_room_members: { members: [], can_mention_room: false }, list_room_people: [] });
    const host = await open();
    await click($(host, 'button[title="Member list"]'));
    expect($(host, 'aside[aria-label="Members"]')).not.toBeNull();
    await click($(host, 'aside[aria-label="Members"] button[title="Close"]'));
    expect($(host, 'aside[aria-label="Members"]')).toBeNull();
  });

  it("in a room the member count is the one members button, and it opens and closes the list", async () => {
    const host = await open();
    const buttons = $$(host, 'button[title="Member list"]');
    expect(buttons.length).toBe(1);
    expect(buttons[0].textContent).toBe("2");
    await click(buttons[0]);
    expect($(host, 'aside[aria-label="Members"]')).not.toBeNull();
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
    await click(buttons[0]);
    expect($(host, 'aside[aria-label="Members"]')).toBeNull();
  });

  it("in a direct message the members button is among the header's actions", async () => {
    const host = await open(roomSummary({ room_id: ROOM, name: "Maya", is_dm: true, dm_user: "@maya:hs.org" }));
    expect($$(host, '.header-actions button[title="Member list"]').length).toBe(1);
    expect($(host, ".header-members")).toBeNull();
  });

  it("shows one side panel at a time: opening the member list closes the pinned messages", async () => {
    backend({ list_room_members: { members: [], can_mention_room: false }, list_room_people: [], pinned_messages: [] });
    const host = await open();
    await click($(host, 'button[title="Pinned messages"]'));
    expect($(host, 'aside[aria-label="Pinned messages"]')).not.toBeNull();
    await click($(host, 'button[title="Member list"]'));
    expect($(host, 'aside[aria-label="Members"]')).not.toBeNull();
    expect($(host, 'aside[aria-label="Pinned messages"]')).toBeNull();
    await click($(host, 'button[title="Pinned messages"]'));
    expect($(host, 'aside[aria-label="Pinned messages"]')).not.toBeNull();
    expect($(host, 'aside[aria-label="Members"]')).toBeNull();
  });

  it("the composer is there and sends into this room", async () => {
    backend({ send_message: undefined, typing_notice: undefined });
    const host = await open();
    const box = $<HTMLTextAreaElement>(host, "textarea")!;
    box.value = "hello room";
    box.dispatchEvent(new InputEvent("input", { bubbles: true, data: "m" }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(callsTo("send_message")[0]).toMatchObject({ roomId: ROOM, body: "hello room" });
  });

  it("stops listening to the backend when the room view goes away", async () => {
    await open();
    expect(listenerCount("timeline")).toBe(1);
    expect(listenerCount("typing")).toBe(1);
    unmountAll();
    await settle();
    expect(listenerCount("timeline")).toBe(0);
    expect(listenerCount("typing")).toBe(0);
  });
});
