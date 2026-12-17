import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Composer from "./Composer";
import type { EventItem } from "./lib/api";
import { loadDraft } from "./lib/drafts";
import { requestMention } from "./lib/mentions";
import { resetPeople } from "./lib/people";
import { backend, callsTo, deferred } from "./test/backend";
import { eventItem, member } from "./test/fixtures";
import { $, $$, byText, click, mount, settle } from "./test/mount";

type Setup = Partial<{
  roomId: string;
  threadId: string;
  replyTo: EventItem | null;
  editing: EventItem | null;
}>;

function setup(initial: Setup = {}) {
  const [roomId, setRoomId] = createSignal(initial.roomId ?? "!a:hs.org");
  const [editing, setEditing] = createSignal<EventItem | null>(initial.editing ?? null);
  const [replyTo, setReplyTo] = createSignal<EventItem | null>(initial.replyTo ?? null);
  const handlers = {
    onCancel: vi.fn(() => {
      setEditing(null);
      setReplyTo(null);
    }),
    onResume: vi.fn((to: { replyTo: EventItem | null; editing: EventItem | null }) => {
      setReplyTo(to.replyTo);
      setEditing(to.editing);
    }),
    onEditLast: vi.fn(),
    onError: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenStore: vi.fn(),
  };
  const host = mount(() => (
    <Composer
      roomId={roomId()}
      threadId={initial.threadId}
      placeholder="Message"
      replyTo={replyTo()}
      editing={editing()}
      {...handlers}
    />
  ));
  const box = () => $<HTMLTextAreaElement>(host, "textarea")!;
  return { host, box, setRoomId, setEditing, setReplyTo, ...handlers };
}

/** Type into the box like a person: set the value and caret, fire `input`. */
async function typeText(box: HTMLTextAreaElement, value: string) {
  box.value = value;
  box.setSelectionRange(value.length, value.length);
  box.dispatchEvent(new InputEvent("input", { bubbles: true, data: value.slice(-1) }));
  await settle();
}

async function press(box: HTMLTextAreaElement, key: string, init: KeyboardEventInit = {}) {
  box.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  await settle();
}

beforeEach(() => {
  resetPeople();
  backend({
    send_message: undefined,
    edit_message: undefined,
    typing_notice: undefined,
    get_user_notes: {},
    list_room_members: {
      members: [member("@alice:hs.org", "Alice Liddell"), member("@bob:hs.org", "Bob")],
      can_mention_room: true,
    },
  });
});

describe("drafts", () => {
  it("restores the unsent text of the room when it is opened", async () => {
    localStorage.setItem("hearth.draft.!a:hs.org", "half written");
    const { box } = setup();
    await settle();
    expect(box().value).toBe("half written");
  });

  it("saves what is typed, and clears the saved draft when the box is emptied", async () => {
    const { box } = setup();
    await typeText(box(), "hello wor");
    expect(loadDraft("!a:hs.org")).toBe("hello wor");
    await typeText(box(), "");
    expect(loadDraft("!a:hs.org")).toBe("");
  });

  it("switching room shows that room's draft, and typing then goes to the new room only", async () => {
    localStorage.setItem("hearth.draft.!b:hs.org", "in b");
    const { box, setRoomId } = setup();
    await typeText(box(), "in a");

    setRoomId("!b:hs.org");
    await settle();
    expect(box().value).toBe("in b");
    expect(loadDraft("!a:hs.org")).toBe("in a");

    await typeText(box(), "in b, more");
    expect(loadDraft("!b:hs.org")).toBe("in b, more");
    expect(loadDraft("!a:hs.org")).toBe("in a");
  });

  it("switching to a room with no draft empties the box instead of carrying text over", async () => {
    const { box, setRoomId } = setup();
    await typeText(box(), "in a");
    setRoomId("!c:hs.org");
    await settle();
    expect(box().value).toBe("");
    expect(loadDraft("!c:hs.org")).toBe("");
    expect(loadDraft("!a:hs.org")).toBe("in a");
  });

  it("keeps a thread's draft apart from the room's", async () => {
    localStorage.setItem("hearth.draft.!a:hs.org", "room text");
    const { box } = setup({ threadId: "$t" });
    await settle();
    expect(box().value).toBe("");
    await typeText(box(), "thread text");
    expect(loadDraft("!a:hs.org", "$t")).toBe("thread text");
    expect(loadDraft("!a:hs.org")).toBe("room text");
  });
});

describe("sending", () => {
  it("Enter sends the trimmed text, clears the box and the draft", async () => {
    const { box, onCancel } = setup();
    await typeText(box(), "  hi there  ");
    await press(box(), "Enter");
    expect(callsTo("send_message")).toEqual([
      { roomId: "!a:hs.org", body: "hi there", replyTo: null, mentions: [], roomMention: false, threadId: null },
    ]);
    expect(box().value).toBe("");
    expect(loadDraft("!a:hs.org")).toBe("");
    expect(onCancel).toHaveBeenCalled();
  });

  it("Shift+Enter does not send, and blank text is never sent", async () => {
    const { box } = setup();
    await typeText(box(), "a");
    await press(box(), "Enter", { shiftKey: true });
    await typeText(box(), "   ");
    await press(box(), "Enter");
    expect(callsTo("send_message")).toEqual([]);
  });

  it("sends into the thread, and as a reply to the chosen message", async () => {
    const { box } = setup({ threadId: "$t", replyTo: eventItem({ event_id: "$orig" }) });
    await typeText(box(), "re");
    await press(box(), "Enter");
    expect(callsTo("send_message")[0]).toMatchObject({ threadId: "$t", replyTo: "$orig" });
  });

  it("when sending fails: reports it and puts the text back", async () => {
    backend({
      send_message: () => {
        throw "offline";
      },
    });
    const { box, onError } = setup();
    await typeText(box(), "important");
    await press(box(), "Enter");
    expect(onError).toHaveBeenCalledWith("offline");
    expect(box().value).toBe("important");
    expect(loadDraft("!a:hs.org")).toBe("important");
  });

  it("the box is cleared immediately, not after the server answers", async () => {
    const d = deferred<void>();
    backend({ send_message: () => d.promise });
    const { box } = setup();
    await typeText(box(), "slow");
    await press(box(), "Enter");
    expect(box().value).toBe("");
    d.resolve();
  });
});

describe("editing", () => {
  it("loads the message into the box without overwriting the draft, and saves the edit", async () => {
    const { box, setEditing } = setup();
    await typeText(box(), "my draft");
    setEditing(eventItem({ body: "old text", item_ref: "$orig" }));
    await settle();
    expect(box().value).toBe("old text");
    expect(loadDraft("!a:hs.org")).toBe("my draft");

    await typeText(box(), "new text");
    expect(loadDraft("!a:hs.org")).toBe("my draft");
    await press(box(), "Enter");
    expect(callsTo("edit_message")).toEqual([
      { roomId: "!a:hs.org", itemRef: "$orig", body: "new text", threadId: null },
    ]);
    expect(callsTo("send_message")).toEqual([]);
  });

  it("cancelling an edit brings the draft back", async () => {
    const { box, setEditing } = setup();
    await typeText(box(), "my draft");
    setEditing(eventItem({ body: "old text" }));
    await settle();
    await press(box(), "Escape");
    expect(box().value).toBe("my draft");
  });

  it("Arrow-up in an empty box asks to edit the last message; not when there is text", async () => {
    const { box, onEditLast } = setup();
    await press(box(), "ArrowUp");
    expect(onEditLast).toHaveBeenCalledTimes(1);
    await typeText(box(), "x");
    await press(box(), "ArrowUp");
    expect(onEditLast).toHaveBeenCalledTimes(1);
  });

  it("a reply shows who is being answered", async () => {
    const { host } = setup({ replyTo: eventItem({ sender: "@zed:hs.org", sender_name: "Zed", body: "question?" }) });
    await settle();
    expect(host.textContent).toContain("Replying to Zed");
    expect(host.textContent).toContain("question?");
  });
});

describe("mentions", () => {
  it("offers matching members after @, inserts the choice, and sends a real mention", async () => {
    const { box, host } = setup();
    await typeText(box(), "hi @ali");
    const options = $$(host, ".mention-option");
    expect(options.map((o) => o.querySelector(".mention-label")?.textContent)).toEqual(["Alice Liddell"]);

    await press(box(), "Enter");
    expect(box().value).toBe("hi @Alice Liddell ");
    expect($$(host, ".mention-option")).toHaveLength(0);
    expect(callsTo("send_message")).toEqual([]);

    await press(box(), "Enter");
    expect(callsTo("send_message")[0]).toMatchObject({
      body: "hi @Alice Liddell",
      mentions: [{ user_id: "@alice:hs.org", text: "@Alice Liddell" }],
    });
  });

  it("never sends a private alias, only the real name", async () => {
    backend({ get_user_notes: { "@alice:hs.org": { alias: "Boss" } } });
    const people = await import("./lib/people");
    await people.loadUserNotes();
    const { box, host } = setup();
    await typeText(box(), "@bo");
    expect($$(host, ".mention-label").map((e) => e.textContent)).toEqual(["Bob", "Boss"]);
    await press(box(), "ArrowDown");
    await press(box(), "Enter");
    expect(box().value).toBe("@Boss ");
    await press(box(), "Enter");
    expect(callsTo("send_message")[0]).toMatchObject({ body: "@Alice Liddell" });
  });

  it("arrow keys move the choice, Escape closes the popup, and a click picks", async () => {
    const { box, host } = setup();
    await typeText(box(), "@");
    expect($$(host, ".mention-option").length).toBeGreaterThan(2);
    await press(box(), "ArrowDown");
    expect($$(host, ".mention-option")[1].getAttribute("aria-selected")).toBe("true");
    await press(box(), "ArrowUp");
    expect($$(host, ".mention-option")[0].getAttribute("aria-selected")).toBe("true");
    await press(box(), "Escape");
    expect($$(host, ".mention-option")).toHaveLength(0);
  });

  it("clicking an option inserts it", async () => {
    const { box, host } = setup();
    await typeText(box(), "@bo");
    const opt = $$(host, ".mention-option")[0];
    opt.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await settle();
    expect(box().value).toBe("@Bob ");
  });

  it("@room is offered only when the room allows it", async () => {
    backend({ list_room_members: { members: [member("@bob:hs.org", "Bob")], can_mention_room: false } });
    const { box, host } = setup();
    await typeText(box(), "@roo");
    expect($$(host, ".mention-option")).toHaveLength(0);
  });

  it("members are fetched once per room, not per keystroke", async () => {
    const { box } = setup();
    await typeText(box(), "@a");
    await typeText(box(), "@al");
    await typeText(box(), "@ali");
    expect(callsTo("list_room_members")).toHaveLength(1);
  });

  it("a request from a profile card appends the mention to the text", async () => {
    const { box } = setup();
    await typeText(box(), "hello");
    requestMention({ userId: "@bob:hs.org", label: "Bob", realName: "Bob" });
    await settle();
    expect(box().value).toBe("hello @Bob ");
    await press(box(), "Enter");
    expect(callsTo("send_message")[0]).toMatchObject({
      body: "hello @Bob",
      mentions: [{ user_id: "@bob:hs.org", text: "@Bob" }],
    });
  });

  it("a message that fails late keeps its mention apart from one with the same name picked since", async () => {
    const slow = deferred<void>();
    backend({ send_message: () => slow.promise });
    const { box } = setup();
    requestMention({ userId: "@bob:hs.org", label: "Bob", realName: "Bob" });
    await settle();
    await press(box(), "Enter");
    // Alice goes by "Bob" too, as an alias.
    requestMention({ userId: "@alice:hs.org", label: "Bob", realName: "Alice Liddell" });
    await settle();
    slow.reject("no network");
    await settle();
    expect(box().value).toBe("@Bob (bob)\n@Bob ");
    backend({ send_message: undefined });
    await press(box(), "Enter");
    expect(callsTo("send_message").slice(-1)[0]).toMatchObject({
      body: "@Bob\n@Alice Liddell",
      mentions: [
        { user_id: "@bob:hs.org", text: "@Bob" },
        { user_id: "@alice:hs.org", text: "@Alice Liddell" },
      ],
    });
  });

  it("members of another room do not leak in after a quick room switch", async () => {
    const slow = deferred<{ members: ReturnType<typeof member>[]; can_mention_room: boolean }>();
    backend({ list_room_members: () => slow.promise });
    const { box, setRoomId, host } = setup();
    await typeText(box(), "@");
    setRoomId("!b:hs.org");
    await settle();
    slow.resolve({ members: [member("@ghost:hs.org", "Ghost")], can_mention_room: false });
    await settle();
    expect(host.textContent).not.toContain("Ghost");
  });
});

describe("typing notice", () => {
  it("is sent while writing and cancelled when the box is emptied", async () => {
    const { box } = setup();
    await typeText(box(), "h");
    expect(callsTo("typing_notice")).toEqual([{ roomId: "!a:hs.org", typing: true }]);
    await typeText(box(), "");
    expect(callsTo("typing_notice").slice(-1)).toEqual([{ roomId: "!a:hs.org", typing: false }]);
  });

  it("ends after a pause", async () => {
    vi.useFakeTimers();
    const { box } = setup();
    box().value = "h";
    box().dispatchEvent(new InputEvent("input", { bubbles: true, data: "h" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo("typing_notice")).toEqual([{ roomId: "!a:hs.org", typing: true }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(callsTo("typing_notice").slice(-1)).toEqual([{ roomId: "!a:hs.org", typing: false }]);
  });
});

describe("panels", () => {
  it("the poll button opens the poll dialog, and Cancel closes it", async () => {
    const { host } = setup();
    expect($(document.body, '[aria-label="Create a poll"]')).toBeNull();
    await click($(host, 'button[title="Create a poll"]'));
    expect($(document.body, '[aria-label="Create a poll"]')).not.toBeNull();
    await click(byText(document.body, "Cancel", "button"));
    expect($(document.body, '[aria-label="Create a poll"]')).toBeNull();
  });

  it("the attach, poll and location buttons are disabled while editing", async () => {
    const { host } = setup({ editing: eventItem() });
    await settle();
    for (const title of ["Send pictures or files", "Create a poll", "Share a location"]) {
      expect($<HTMLButtonElement>(host, `button[title="${title}"]`)!.disabled).toBe(true);
    }
  });

  it("the emoji button toggles the panel", async () => {
    backend({ get_settings: {}, sticker_packs: [] });
    const { host } = setup();
    const toggle = $(host, 'button[title="Emoji, GIFs and stickers"]')!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
});
