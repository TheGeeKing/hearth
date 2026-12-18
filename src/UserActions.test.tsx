import { beforeEach, describe, expect, it } from "vitest";
import { configureUserActions, ModerationDialog, userMenuItems } from "./UserActions";
import type { MenuItem } from "./ContextMenu";
import type { UserPermissions } from "./lib/api";
import { backend, callsTo, deferred } from "./test/backend";
import { click, mount, settle, type } from "./test/mount";

configureUserActions({ ownUserId: () => "@me:x", onOpenRoom: () => {} });

const verifyItem = (userId: string) =>
  userMenuItems({ userId, roomId: null }, null).find(
    (item) => item !== "separator" && "label" in item && item.label === "Verify",
  );
const press = (userId: string) => (verifyItem(userId) as { onClick: () => void }).onClick();

describe("verifying someone", () => {
  it("is offered for other people only", () => {
    expect(verifyItem("@them:x")).toBeDefined();
    expect(verifyItem("@me:x")).toBeUndefined();
  });

  it("asks the backend and says why when it cannot", async () => {
    backend({
      verify_user: () => {
        throw "Verify this session before verifying other people";
      },
    });
    mount(() => <ModerationDialog />);
    press("@them:x");
    await settle();
    expect(callsTo("verify_user")).toEqual([{ userId: "@them:x" }]);
    expect(document.body.textContent).toContain("Verify this session before verifying other people");
    // The window belongs to the module, not to the mount: close it for the next test.
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Close"));
  });
});

// --- The menu of a person, and asking before it hurts them ---

const read = (items: MenuItem[]) =>
  items
    .map((i) => {
      if (i === "separator") return "|";
      if ("heading" in i || "row" in i) return "?";
      return `${i.checked ? "✓ " : ""}${i.label}${i.items ? " ▸" : ""}`;
    })
    .join(" · ")
    .split(" · | · ")
    .join(" | ")
    .replace(/^\| · | · \|$/g, "");

const standing = (over: Partial<UserPermissions> = {}): UserPermissions => ({
  rank: 0,
  can_kick: true,
  can_ban: true,
  can_unban: true,
  can_remove_messages: true,
  assignable_ranks: [-1, 0, 50, 100],
  ignored: false,
  membership: "joined",
  ...over,
});
const subject = { userId: "@them:x", roomId: "!r:x", name: "Them", roomName: "Garden" };
const menu = (perms: UserPermissions | null, over: Partial<typeof subject> & { onCard?: boolean } = {}) =>
  userMenuItems({ ...subject, ...over }, perms);
type Found = { label: string; items?: MenuItem[]; onClick?: () => unknown };
const find = (items: MenuItem[], label: string) =>
  items.find((i) => i !== "separator" && "label" in i && i.label === label) as Found;

describe("the menu of a person", () => {
  beforeEach(() => backend({ get_muted_users: [] }));

  it("is in this order for a member we may do everything to", () => {
    expect(read(menu(standing()))).toBe(
      "View profile · Send message · Mention | Edit alias · Copy user ID · Share profile · Verify | Role ▸ | " +
        "Stop them writing here · Silence their notifications | Remove recent messages · Remove from room · Ban · Ignore",
    );
  });

  it("shows the current role ticked, and the ranks we may give", () => {
    const role = find(menu(standing({ rank: 50 })), "Role");
    expect(read(role.items!)).toBe("Admin · ✓ Moderator · Member · Can't write");
    expect(read(find(menu(standing({ assignable_ranks: [0, 50] })), "Role").items!)).toBe("Moderator · ✓ Member");
  });

  it("has no role, no silencing and no removal for someone we can't act on", () => {
    expect(
      read(
        menu(
          standing({
            assignable_ranks: [],
            can_kick: false,
            can_ban: false,
            can_unban: false,
            can_remove_messages: false,
            rank: 100,
          }),
        ),
      ),
    ).toBe(
      "View profile · Send message · Mention | Edit alias · Copy user ID · Share profile · Verify | " +
        "Silence their notifications | Ignore",
    );
  });

  it("is only about the person when nothing is known of the room, and leaves out View profile on the card", () => {
    expect(read(menu(null, { onCard: true }))).toBe(
      "Send message · Mention | Edit alias · Copy user ID · Share profile · Verify | Silence their notifications | Ignore",
    );
    expect(read(userMenuItems({ userId: "@them:x", roomId: null }, null))).toBe(
      "View profile · Send message | Edit alias · Copy user ID · Share profile · Verify | Silence their notifications | Ignore",
    );
  });

  it("turns Remove and Ban into Unban for a banned person and Cancel invitation for an invited one", () => {
    const risky = (m: UserPermissions["membership"]) => read(menu(standing({ membership: m }))).split(" | ").pop();
    expect(risky("banned")).toBe("Remove recent messages · Unban · Ignore");
    expect(risky("invited")).toBe("Remove recent messages · Cancel invitation · Ban · Ignore");
    expect(risky("left")).toBe("Remove recent messages · Ban · Ignore");
    expect(read(menu(standing({ membership: "banned", can_unban: false }))).split(" | ").pop()).toBe(
      "Remove recent messages · Ignore",
    );
  });

  it("offers Let them write again to someone who can't write, and nothing about themselves", () => {
    expect(read(menu(standing({ rank: -1 })))).toContain("Let them write again");
    configureUserActions({ ownUserId: () => "@them:x", onOpenRoom: () => {} });
    expect(read(menu(standing({ assignable_ranks: [], can_kick: false, can_ban: false, can_remove_messages: false })))).toBe(
      "View profile | Copy user ID · Share profile",
    );
    configureUserActions({ ownUserId: () => "@me:x", onOpenRoom: () => {} });
  });

  it("keeps the entries the room menu picks by name", () => {
    const labels = menu(standing(), { roomId: null as never }).flatMap((i) => (i !== "separator" && "label" in i ? [i.label] : []));
    expect(labels).toEqual(expect.arrayContaining(["Verify", "Ignore"]));
    expect(read(menu(standing({ ignored: true })))).toContain("Stop ignoring");
  });
});

describe("asking first", () => {
  const press = (label: string, perms = standing()) => find(menu(perms), label).onClick!();
  const dialog = () => document.querySelector('[role="dialog"]');
  const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(".modal-actions button")].find((b) => b.textContent === text);

  it("names the person and the room, and does nothing before the answer", async () => {
    backend({ kick_user: undefined, ban_user: undefined });
    mount(() => <ModerationDialog />);
    for (const [label, title, words] of [
      ["Remove from room", "Remove from room", "removed from Garden"],
      ["Ban", "Ban from room", "removed from Garden and cannot join"],
    ]) {
      press(label);
      await settle();
      expect(dialog()!.getAttribute("aria-label")).toBe(title);
      expect(dialog()!.textContent).toContain("Them");
      expect(dialog()!.textContent).toContain(words);
      await click(button("Cancel"));
      expect(dialog()).toBeNull();
    }
    expect(callsTo("kick_user")).toEqual([]);
    expect(callsTo("ban_user")).toEqual([]);
  });

  it("removes with the reason that was typed, and unbans, cancels an invitation and stops writing", async () => {
    backend({ kick_user: undefined, unban_user: undefined, cancel_invitation: undefined, set_user_rank: undefined });
    mount(() => <ModerationDialog />);
    press("Remove from room");
    await settle();
    await type(document.querySelector<HTMLInputElement>(".modal input"), "rude");
    await click(button("Remove"));
    expect(callsTo("kick_user")).toEqual([{ roomId: "!r:x", userId: "@them:x", reason: "rude" }]);

    press("Unban", standing({ membership: "banned" }));
    await settle();
    await click(button("Unban"));
    expect(callsTo("unban_user")).toEqual([{ roomId: "!r:x", userId: "@them:x" }]);

    press("Cancel invitation", standing({ membership: "invited" }));
    await settle();
    await click(button("Cancel invitation"));
    expect(callsTo("cancel_invitation")).toEqual([{ roomId: "!r:x", userId: "@them:x" }]);

    press("Stop them writing here");
    await settle();
    expect(callsTo("set_user_rank")).toEqual([]);
    await click(button("Stop them writing"));
    expect(callsTo("set_user_rank")).toEqual([{ roomId: "!r:x", userId: "@them:x", rank: -1 }]);
  });

  it("asks before giving admin, and gives the other roles at once", async () => {
    backend({ set_user_rank: undefined });
    mount(() => <ModerationDialog />);
    const role = find(menu(standing()), "Role").items as unknown as { label: string; onClick: () => unknown }[];
    const choose = (label: string) => role.find((r) => r.label === label)!.onClick();

    await choose("Moderator");
    expect(callsTo("set_user_rank")).toEqual([{ roomId: "!r:x", userId: "@them:x", rank: 50 }]);

    await choose("Admin");
    await settle();
    expect(dialog()!.textContent).toContain("You won't be able to take this back");
    expect(dialog()!.textContent).toContain("Garden");
    expect(callsTo("set_user_rank")).toHaveLength(1);
    await click(button("Cancel"));
    expect(callsTo("set_user_rank")).toHaveLength(1);

    await choose("Admin");
    await settle();
    await click(button("Make admin"));
    expect(callsTo("set_user_rank")[1]).toEqual({ roomId: "!r:x", userId: "@them:x", rank: 100 });
  });

  it("asks the backend for the room's name when it was not given, and waits for it", async () => {
    const name = deferred<{ name: string }>();
    backend({ room_settings: () => name.promise });
    mount(() => <ModerationDialog />);
    find(userMenuItems({ userId: "@them:x", roomId: "!r:x" }, standing()), "Ban").onClick!();
    await settle();
    expect(button("Ban")!.disabled).toBe(true);
    name.resolve({ name: "Compost club" });
    await settle();
    expect(dialog()!.textContent).toContain("Compost club");
    expect(button("Ban")!.disabled).toBe(false);
  });

  it("says how many messages went, and how many did not", async () => {
    backend({ remove_recent_messages: { removed: 3, failed: 1 } });
    mount(() => <ModerationDialog />);
    press("Remove recent messages");
    await settle();
    expect(dialog()!.textContent).toContain("among the messages loaded here");
    await type(document.querySelector<HTMLInputElement>('.modal input[type="number"]'), "500");
    await click(button("Remove messages"));
    expect(callsTo("remove_recent_messages")).toEqual([{ roomId: "!r:x", userId: "@them:x", limit: 100 }]);
    expect(dialog()!.textContent).toContain("3 messages removed. 1 could not be removed.");
    await click(button("Close"));
    expect(dialog()).toBeNull();
  });

  it("tells when the backend refuses, and stays open", async () => {
    backend({
      unban_user: () => {
        throw "This person isn't banned";
      },
    });
    mount(() => <ModerationDialog />);
    press("Unban", standing({ membership: "banned" }));
    await settle();
    await click(button("Unban"));
    expect(dialog()!.textContent).toContain("This person isn't banned");
  });
});
