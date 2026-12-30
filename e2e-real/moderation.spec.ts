import type { Ui } from "./ui-types";
import { expect, test } from "./fixtures";
import { Matrix, MatrixError, type Event } from "./server";
import { message, openRoom } from "./ui";

const MODERATION = ["Role", "Remove recent messages", "Remove from room", "Ban"];

const member = (page: Ui, userId: string) => page.locator(`.member-item[data-key="${userId}"]`);

/** Open the member list of the open room. */
async function openMembers(page: Ui) {
  await page.getByTitle("Member list").click();
  await expect(page.getByRole("complementary", { name: "Members" })).toBeVisible();
}

/** The names of the entries of a person's menu in the member list, closed again after. */
async function menuOf(page: Ui, userId: string): Promise<string[]> {
  await member(page, userId).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Copy user ID" })).toBeVisible();
  const names = await menu.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  return names.map((n) => n.trim());
}

/** Choose an entry of a person's menu in the member list. */
async function choose(page: Ui, userId: string, entry: string, sub?: string) {
  await member(page, userId).click({ button: "right" });
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
  // The ranks are entries that are ticked or not.
  if (sub) await page.getByRole("menuitemcheckbox", { name: sub, exact: true }).click();
}

/**
 * Wait until the app gives a person this rank. The homeserver has it first: until the app's sync brings
 * it, the menu still ticks the old rank, and choosing that one again does nothing.
 */
async function expectRole(page: Ui, userId: string, role: string) {
  const menu = page.getByRole("menu");
  await expect(async () => {
    await member(page, userId).click({ button: "right", timeout: 5000 });
    try {
      await page.getByRole("menuitem", { name: "Role", exact: true }).click({ timeout: 5000 });
      await expect(page.getByRole("menuitemcheckbox", { name: role, exact: true })).toHaveAttribute("aria-checked", "true", { timeout: 500 });
    } finally {
      // The ranks are a menu of their own: Escape closes one at a time.
      for (let i = 0; i < 5 && (await menu.count()) > 0; i++) await page.keyboard.press("Escape");
    }
    await expect(menu).toHaveCount(0, { timeout: 5000 });
  }).toPass({ timeout: 30_000 });
}

/** The events of Carol in the room, as the homeserver keeps them: a removed one has no body any more. */
const bodiesOf = async (matrix: Matrix, roomId: string, sender: string) =>
  (await matrix.messages(roomId)).filter((e: Event) => e.type === "m.room.message" && e.sender === sender).map((e) => e.content.body ?? null);

test("[9] an admin moderates a member: rank, messages, removal, ban, unban", async ({ aliceApp: alice, server }) => {
  const carol = await server.createUser("carol");
  const dave = await server.createUser("dave");
  const c = new Matrix(carol);
  const d = new Matrix(dave);
  const roomId = await alice.matrix.createRoom({ name: "Allotment rules", preset: "public_chat" });
  await c.join(roomId);
  await d.join(roomId);
  await c.send(roomId, "carol one");
  await d.send(roomId, "dave in between");
  await c.send(roomId, "carol two");
  await c.send(roomId, "carol three");

  const { page } = alice.app;
  await openRoom(alice.app, roomId);
  for (const text of ["carol one", "dave in between", "carol three"]) await expect(message(page, text)).toBeVisible();
  await openMembers(page);
  await expect(member(page, carol.userId)).toBeVisible();

  // Moderator, then member again.
  await choose(page, carol.userId, "Role", "Moderator");
  await expect.poll(() => alice.matrix.powerLevel(roomId, carol.userId)).toBe(50);
  await expectRole(page, carol.userId, "Moderator");
  await choose(page, carol.userId, "Role", "Member");
  await expect.poll(async () => (await alice.matrix.powerLevel(roomId, carol.userId)) ?? 0).toBe(0);

  // Remove recent messages: Carol's three, nobody else's.
  await choose(page, carol.userId, "Remove recent messages");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Remove messages" }).click();
  await expect(dialog.getByText("3 messages removed.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.poll(() => bodiesOf(alice.matrix, roomId, carol.userId)).toEqual([null, null, null]);
  expect(await bodiesOf(alice.matrix, roomId, dave.userId)).toEqual(["dave in between"]);
  await expect(message(page, "carol one")).toHaveCount(0);
  await expect(message(page, "dave in between")).toBeVisible();

  // Remove from the room: Carol is out, and can come back (the room is public).
  await choose(page, carol.userId, "Remove from room");
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(member(page, carol.userId)).toHaveCount(0);
  expect(await alice.matrix.membership(roomId, carol.userId)).toBe("leave");
  await c.join(roomId);
  expect(await alice.matrix.membership(roomId, carol.userId)).toBe("join");
  await expect(member(page, carol.userId)).toBeVisible();

  // Ban: Carol cannot join again.
  await choose(page, carol.userId, "Ban");
  await dialog.getByRole("button", { name: "Ban", exact: true }).click();
  await expect(member(page, carol.userId)).toHaveCount(0);
  expect(await alice.matrix.membership(roomId, carol.userId)).toBe("ban");
  await expect(c.join(roomId)).rejects.toMatchObject({ status: 403 });
  expect(await alice.matrix.membership(roomId, carol.userId)).toBe("ban");

  // Unban, from the list of the banned: Carol is out of the room, and can join again.
  await page.getByRole("button", { name: /^Banned \(1\)/ }).click();
  await page.getByRole("button", { name: /^Unban/ }).click();
  await dialog.getByRole("button", { name: "Unban", exact: true }).click();
  await expect.poll(() => alice.matrix.membership(roomId, carol.userId)).toBe("leave");
  await c.join(roomId);
  expect(await alice.matrix.membership(roomId, carol.userId)).toBe("join");
  // Dave was never touched.
  expect(await alice.matrix.membership(roomId, dave.userId)).toBe("join");
  expect(await bodiesOf(alice.matrix, roomId, dave.userId)).toEqual(["dave in between"]);
});

test("[9] a member has no moderation, the homeserver refuses it too, and a moderator gets it live", async ({
  aliceApp: alice,
  bobApp: bob,
  server,
}) => {
  const carol = await server.createUser("carol");
  const c = new Matrix(carol);
  const roomId = await alice.matrix.createRoom({ name: "Open house", preset: "public_chat", invite: [bob.user.userId] });
  await bob.matrix.join(roomId);
  await c.join(roomId);
  const said = await c.send(roomId, "carol was here");

  const { page } = bob.app;
  await openRoom(bob.app, roomId);
  await openMembers(page);
  await expect(member(page, carol.userId)).toBeVisible();

  // A member's menu on Carol: nobody to rank, remove or ban.
  const before = await menuOf(page, carol.userId);
  for (const entry of MODERATION) expect(before).not.toContain(entry);
  // And the homeserver says no to the same things.
  await expect(bob.matrix.kick(roomId, carol.userId)).rejects.toMatchObject({ status: 403 });
  await expect(bob.matrix.ban(roomId, carol.userId)).rejects.toMatchObject({ status: 403 });
  await expect(bob.matrix.redact(roomId, said)).rejects.toBeInstanceOf(MatrixError);
  await expect(bob.matrix.setPowerLevel(roomId, carol.userId, 50)).rejects.toMatchObject({ status: 403 });
  expect(await alice.matrix.membership(roomId, carol.userId)).toBe("join");
  expect(await bodiesOf(alice.matrix, roomId, carol.userId)).toEqual(["carol was here"]);

  // Alice makes Bob a moderator: his menu on Carol gets the actions, with no reload. Ranks stay
  // out: changing them needs the power of an admin.
  await alice.matrix.setPowerLevel(roomId, bob.user.userId, 50);
  await expect
    .poll(async () => (await menuOf(page, carol.userId)).filter((n) => MODERATION.includes(n)).sort(), { timeout: 30_000 })
    .toEqual(["Ban", "Remove from room", "Remove recent messages"]);
  // Not against Alice, who runs the room.
  await expect(member(page, alice.user.userId)).toBeVisible();
  const onAlice = await menuOf(page, alice.user.userId);
  for (const entry of ["Role", "Remove from room", "Ban"]) expect(onAlice).not.toContain(entry);
  await expect(bob.matrix.ban(roomId, alice.user.userId)).rejects.toMatchObject({ status: 403 });
  await expect(bob.matrix.kick(roomId, alice.user.userId)).rejects.toMatchObject({ status: 403 });
  expect(await alice.matrix.membership(roomId, alice.user.userId)).toBe("join");
  // Removing messages is no matter of rank: the homeserver lets a moderator redact anybody's,
  // and that is the one entry the menu keeps on Alice.
  expect(onAlice).toContain("Remove recent messages");
});
