import { afterEach, describe, expect, it } from "vitest";
import { flush } from "solid-js";
import { closeHelp, closeSwitcher, keyLabel, neighbour, neighbourUnread, shortcutFor, SHORTCUTS, toggleHelp, toggleSwitcher } from "./shortcuts";
import { roomSummary } from "../test/fixtures";
import { ShortcutHelp } from "../Shortcuts";
import { mount } from "../test/mount";

const key = (init: KeyboardEventInit & { key: string }) => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
const id = (e: KeyboardEvent, layers = 0) => shortcutFor(e, layers)?.id ?? null;

afterEach(() => {
  closeSwitcher();
  closeHelp();
  flush();
});

describe("shortcutFor", () => {
  it("knows each key of the table, by what it types", () => {
    expect(id(key({ key: "k", ctrlKey: true }))).toBe("switcher");
    expect(id(key({ key: "K", ctrlKey: true }))).toBe("switcher");
    expect(id(key({ key: "N", ctrlKey: true, shiftKey: true }))).toBe("new-chat");
    expect(id(key({ key: "ArrowUp", altKey: true, shiftKey: true }))).toBe("previous-unread");
    expect(id(key({ key: "ArrowUp", altKey: true }))).toBe("previous");
    expect(id(key({ key: "ArrowLeft", altKey: true }))).toBeNull();
  });

  it("leaves a key alone that was taken, is held down, or composes a character", () => {
    const taken = key({ key: "k", ctrlKey: true });
    taken.preventDefault();
    expect(id(taken)).toBeNull();
    expect(id(key({ key: "k", ctrlKey: true, repeat: true }))).toBeNull();
    expect(id(key({ key: "k", ctrlKey: true, isComposing: true }))).toBeNull();
  });

  it("does nothing on AltGr, which is how some keyboards type characters", () => {
    expect(id(key({ key: "k", ctrlKey: true, altKey: true, modifierAltGraph: true }))).toBeNull();
    expect(id(key({ key: "ArrowUp", ctrlKey: true, altKey: true, modifierAltGraph: true }))).toBeNull();
  });

  it("with a window open, only Ctrl+K and Ctrl+/ act, and only to close their own", () => {
    const k = key({ key: "k", ctrlKey: true });
    const slash = key({ key: "/", ctrlKey: true });
    expect(id(key({ key: ",", ctrlKey: true }), 1)).toBeNull();
    expect(id(key({ key: "ArrowDown", altKey: true }), 1)).toBeNull();
    expect(id(k, 1)).toBeNull();
    toggleSwitcher();
    flush();
    expect(id(k, 1)).toBe("switcher");
    expect(id(slash, 1)).toBeNull();
    toggleHelp();
    flush();
    expect(id(slash, 1)).toBe("help");
    expect(id(k, 1)).toBeNull();
  });

  it("takes Escape only when the keyboard is not writing in a box", () => {
    const box = document.createElement("textarea");
    const button = document.createElement("button");
    document.body.append(box, button);
    const onBox = key({ key: "Escape" });
    box.dispatchEvent(onBox);
    expect(id(onBox)).toBeNull();
    const onButton = key({ key: "Escape" });
    button.dispatchEvent(onButton);
    expect(id(onButton)).toBe("read");
    expect(id(key({ key: "Escape" }), 1)).toBeNull();
    box.remove();
    button.remove();
  });
});

describe("neighbour", () => {
  const order = ["!a", "!b", "!c"];
  it("goes one step either way and stops at the ends", () => {
    expect(neighbour(order, "!b", 1)).toBe("!c");
    expect(neighbour(order, "!b", -1)).toBe("!a");
    expect(neighbour(order, "!c", 1)).toBeNull();
    expect(neighbour(order, "!a", -1)).toBeNull();
  });
  it("starts from the end asked for when the room is not in the list", () => {
    expect(neighbour(order, null, 1)).toBe("!a");
    expect(neighbour(order, "!gone", -1)).toBe("!c");
    expect(neighbour([], null, 1)).toBeNull();
  });
});

describe("neighbourUnread", () => {
  const rooms = [
    roomSummary({ room_id: "!a", unread_notifications: 1 }),
    roomSummary({ room_id: "!b" }),
    roomSummary({ room_id: "!c", marked_unread: true }),
    roomSummary({ room_id: "!m", unread_notifications: 4 }),
    roomSummary({ room_id: "!i", is_invite: true }),
  ];
  const order = ["!a", "!b", "!c", "!m", "!i"];
  const muted = new Set(["!m"]);
  it("skips what is read, muted or an invitation, and wraps round", () => {
    expect(neighbourUnread(order, rooms, muted, "!a", 1)).toBe("!c");
    expect(neighbourUnread(order, rooms, muted, "!c", 1)).toBe("!a");
    expect(neighbourUnread(order, rooms, muted, "!a", -1)).toBe("!c");
    expect(neighbourUnread(order, rooms, muted, "!b", -1)).toBe("!a");
  });
  it("finds nothing when the open room is the only one", () => {
    expect(neighbourUnread(["!a", "!b"], rooms, muted, "!a", 1)).toBeNull();
  });
});

describe("the help window", () => {
  it("lists every shortcut of the table, with its keys", () => {
    mount(() => <ShortcutHelp />);
    flush();
    const rows = [...document.querySelectorAll(".shortcut-list li")].map((li) => li.textContent);
    expect(rows).toEqual(SHORTCUTS.map((s) => `${s.label}${keyLabel(s.keys)}`));
  });
});
