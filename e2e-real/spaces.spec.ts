import { signedIn, type App } from "./app";
import { expect, test, type Person } from "./fixtures";
import type { Matrix } from "./server";
import { homeRow, makeSpace, openSpace, openSpaceMenu, roomRow, spaceButton } from "./ui";
import type { Ui } from "./ui-types";

/** Invite a person to the open space from its home, by their ID. */
async function inviteToSpace(page: Ui, userId: string) {
  await page.locator(".space-home").getByRole("button", { name: "Invite" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Search people").fill(userId);
  await dialog.getByRole("option", { name: new RegExp(userId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first().click();
  await dialog.getByRole("button", { name: /^Invite/ }).click();
  await expect(page.getByText(/^Invited /)).toBeVisible();
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Done" }).click();
}

test("[6] an invitation to a space is answered from the app and takes its rooms with it", async ({
  aliceApp: alice,
  bobApp: bob,
}) => {
  const { spaceId, roomIds } = await makeSpace(alice.matrix, "Allotments", [{ name: "Compost" }, { name: "Seeds" }]);
  const [compost, seeds] = roomIds;

  // Before the invitation Bob has nothing of it.
  await expect(signedIn(bob.app.page)).toBeVisible();
  expect(await alice.matrix.membership(spaceId, bob.user.userId)).toBe("absent");
  await expect(spaceButton(bob.app.page, spaceId)).toHaveCount(0);

  await openSpace(alice.app, spaceId);
  await inviteToSpace(alice.app.page, bob.user.userId);
  expect(await alice.matrix.membership(spaceId, bob.user.userId)).toBe("invite");

  // Bob sees the invitation and takes it.
  await roomRow(bob.app.page, spaceId).click();
  await expect(bob.app.page.getByText("invited you to join this space")).toBeVisible();
  await bob.app.page.getByRole("button", { name: "Accept" }).click();
  await expect(spaceButton(bob.app.page, spaceId)).toBeVisible({ timeout: 30_000 });
  await openSpace(bob.app, spaceId);
  await expect(homeRow(bob.app.page, "Compost")).toBeVisible();
  await expect(homeRow(bob.app.page, "Seeds")).toBeVisible();
  await homeRow(bob.app.page, "Compost").getByRole("button", { name: "Join" }).click();
  await expect(homeRow(bob.app.page, "Compost").getByRole("button", { name: "Open" })).toBeVisible();

  // The server: invited, then joined, the space lists both rooms, and Bob is in one of them only.
  expect(await alice.matrix.membership(spaceId, bob.user.userId)).toBe("join");
  expect((await alice.matrix.children(spaceId)).sort()).toEqual([compost, seeds].sort());
  expect(await alice.matrix.membership(compost, bob.user.userId)).toBe("join");
  expect(await alice.matrix.membership(seeds, bob.user.userId)).toBe("absent");
});

test("[6] declining an invitation to a space leaves nothing of it", async ({ aliceApp: alice, bobApp: bob }) => {
  const { spaceId } = await makeSpace(alice.matrix, "Orchard", [{ name: "Apples" }]);
  await openSpace(alice.app, spaceId);
  await inviteToSpace(alice.app.page, bob.user.userId);

  await expect(spaceButton(bob.app.page, spaceId)).toHaveCount(0);
  await roomRow(bob.app.page, spaceId).click();
  await bob.app.page.getByRole("button", { name: "Decline" }).click();
  await expect.poll(() => alice.matrix.membership(spaceId, bob.user.userId)).toBe("leave");
  await expect(roomRow(bob.app.page, spaceId)).toHaveCount(0);
  await expect(spaceButton(bob.app.page, spaceId)).toHaveCount(0);
  expect(await bob.matrix.joinedRooms()).toEqual([]);
});

/** The `via` of the space's `m.space.child` for a room, or null when it lists none. */
async function viaOf(matrix: Matrix, spaceId: string, roomId: string): Promise<string[] | null> {
  const child = await matrix.state(spaceId, "m.space.child", roomId);
  return (child?.via as string[] | undefined) ?? null;
}

test("[7] a room made from a space's menu is listed in the space, and its members can join it", async ({
  aliceApp: alice,
}) => {
  const { spaceId } = await makeSpace(alice.matrix, "Greenhouse", [{ name: "Tomatoes" }]);
  const { page } = alice.app;
  await openSpace(alice.app, spaceId);

  await openSpaceMenu(alice.app, spaceId);
  await page.getByRole("menuitem", { name: "Add" }).click();
  await page.getByRole("menuitem", { name: "New room" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Room name").fill("Peppers");
  // It starts in the space, open to the space's members.
  await expect(dialog.getByLabel("Where")).toHaveValue(spaceId);
  await expect(dialog.getByRole("radio", { name: /^Members of Greenhouse/ })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "Create room" }).click();
  await expect(page.getByRole("heading", { name: "Peppers" }).first()).toBeVisible({ timeout: 30_000 });

  const ids = await alice.matrix.children(spaceId);
  expect(ids).toHaveLength(2);
  const made = (await Promise.all(ids.map(async (id) => [id, (await alice.matrix.state(id, "m.room.name"))?.name] as const))).find(
    ([, name]) => name === "Peppers",
  )![0];
  expect(made).toBeTruthy();

  // The server: listed with a `via`, restricted to the space, named.
  expect(await viaOf(alice.matrix, spaceId, made)).toEqual(["hearth.test"]);
  const rules = await alice.matrix.state(made, "m.room.join_rules");
  expect(rules?.join_rule).toBe("restricted");
  expect(rules?.allow).toEqual([{ type: "m.room_membership", room_id: spaceId }]);
  expect((await alice.matrix.state(made, "m.room.name"))?.name).toBe("Peppers");

  // The app: in the space's list, and in its home.
  await expect(roomRow(page, made)).toBeVisible();
  await page.locator(".space-title").click();
  await expect(homeRow(page, "Peppers")).toBeVisible();
  await expect(homeRow(page, "Tomatoes")).toBeVisible();

  // Still there after the app starts again.
  await alice.app.quit();
  alice.app = await alice.app.relaunch();
  await expect(signedIn(alice.app.page)).toBeVisible({ timeout: 60_000 });
  await openSpace(alice.app, spaceId);
  await expect(homeRow(alice.app.page, "Peppers")).toBeVisible();
  await alice.app.page.getByRole("button", { name: "Greenhouse", exact: true }).first().click().catch(() => {});
  await expect(roomRow(alice.app.page, made)).toBeVisible();
});

test("[7] a room made with no space is not listed in any", async ({ aliceApp: alice }) => {
  const { spaceId } = await makeSpace(alice.matrix, "Shed", [{ name: "Tools" }]);
  const { page } = alice.app;
  await openSpace(alice.app, spaceId);
  await openSpaceMenu(alice.app, spaceId);
  await page.getByRole("menuitem", { name: "Add" }).click();
  await page.getByRole("menuitem", { name: "New room" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Room name").fill("Loose");
  await dialog.getByLabel("Where").selectOption({ label: "No space" });
  await dialog.getByRole("button", { name: "Create room" }).click();
  await expect(page.getByRole("heading", { name: "Loose" }).first()).toBeVisible({ timeout: 30_000 });

  const rooms = await alice.matrix.joinedRooms();
  const loose = (
    await Promise.all(rooms.map(async (id) => [id, (await alice.matrix.state(id, "m.room.name"))?.name] as const))
  ).find(([, name]) => name === "Loose")![0];
  expect(await viaOf(alice.matrix, spaceId, loose)).toBeNull();
  expect((await alice.matrix.state(loose, "m.room.join_rules"))?.join_rule).toBe("invite");
  expect(await alice.matrix.children(spaceId)).toHaveLength(1);
  await openSpace(alice.app, spaceId);
  await expect(homeRow(page, "Tools")).toBeVisible();
  await expect(homeRow(page, "Loose")).toHaveCount(0);
});

/**
 * Alice has a space of three rooms and a room outside it; Bob is in all of them (joined over HTTP,
 * so the app only has the leaving to do). Bob's window shows the space.
 */
async function bobInASpace(alice: Person, bob: Person) {
  const { spaceId, roomIds } = await makeSpace(alice.matrix, "Co-op", [{ name: "Rota" }, { name: "Seeds swap" }, { name: "Tool shed" }]);
  const outside = await alice.matrix.createRoom({ name: "Pub quiz", preset: "private_chat", invite: [bob.user.userId] });
  await alice.matrix.invite(spaceId, bob.user.userId);
  await bob.matrix.join(spaceId);
  for (const id of roomIds) await bob.matrix.join(id);
  await bob.matrix.join(outside);
  // The app must know it is in all of them before it draws the space's home, which takes their
  // state from the room list and is not drawn again for a change that came late.
  for (const id of [spaceId, ...roomIds, outside]) {
    await expect
      .poll(() => bob.app.invoke<boolean>("room_reachable", { roomId: id }), { message: `the app knows Bob joined ${id}` })
      .toBe(true);
  }
  await openSpace(bob.app, spaceId);
  for (const name of ["Rota", "Seeds swap", "Tool shed"]) await expect(homeRow(bob.app.page, name).getByRole("button", { name: "Open" })).toBeVisible({ timeout: 30_000 });
  return { spaceId, roomIds, outside };
}

/** Everybody's membership as the homeserver has it, in the order of `rooms`. */
const membershipsOf = (alice: Person, bob: Person, rooms: string[]) =>
  Promise.all(rooms.map((id) => alice.matrix.membership(id, bob.user.userId)));

/** Right-click the space in the rail, "Leave space", and wait for its rooms to be listed. */
async function startLeaving(app: App, spaceId: string) {
  await openSpaceMenu(app, spaceId);
  await app.page.getByRole("menuitem", { name: "Leave space" }).click();
  const dialog = app.page.getByRole("dialog");
  await expect(dialog.getByRole("radio", { name: /^Choose/ })).toBeVisible();
  return dialog;
}

test("[8] leaving a space with some of its rooms leaves exactly those", async ({ aliceApp: alice, bobApp: bob }) => {
  const { spaceId, roomIds, outside } = await bobInASpace(alice, bob);
  const [rota, swap, shed] = roomIds;
  const dialog = await startLeaving(bob.app, spaceId);
  await dialog.getByRole("radio", { name: /^Choose/ }).click();
  await dialog.getByRole("checkbox", { name: /Seeds swap/ }).check();
  await dialog.getByRole("button", { name: "Leave space and 1 room", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // The app: the space and the ticked room are gone, the others stay.
  await expect(spaceButton(bob.app.page, spaceId)).toHaveCount(0);
  await bob.app.page.getByRole("button", { name: "Rooms", exact: true }).click();
  await expect(roomRow(bob.app.page, rota)).toBeVisible();
  await expect(roomRow(bob.app.page, shed)).toBeVisible();
  await expect(roomRow(bob.app.page, outside)).toBeVisible();
  await expect(roomRow(bob.app.page, swap)).toHaveCount(0);

  // The server: `leave` for the space and the ticked room, `join` for everything else.
  expect(await membershipsOf(alice, bob, [spaceId, swap, rota, shed, outside])).toEqual(["leave", "leave", "join", "join", "join"]);
  expect((await bob.matrix.joinedRooms()).sort()).toEqual([rota, shed, outside].sort());
});

test("[8] leaving a space without choosing leaves only the space", async ({ aliceApp: alice, bobApp: bob }) => {
  const { spaceId, roomIds, outside } = await bobInASpace(alice, bob);
  const dialog = await startLeaving(bob.app, spaceId);
  await expect(dialog.getByRole("radio", { name: /^Don't leave its rooms/ })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "Leave space", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(spaceButton(bob.app.page, spaceId)).toHaveCount(0);

  expect(await membershipsOf(alice, bob, [spaceId, ...roomIds, outside])).toEqual(["leave", "join", "join", "join", "join"]);
  await bob.app.page.getByRole("button", { name: "Rooms", exact: true }).click();
  for (const id of [...roomIds, outside]) await expect(roomRow(bob.app.page, id)).toBeVisible();
});

test("[8] a space joined while the room list was behind still shows its rooms", async ({ aliceApp: alice, bobApp: bob }) => {
  const { spaceId, roomIds } = await makeSpace(alice.matrix, "Late", [{ name: "Rota" }, { name: "Seeds swap" }]);
  // Bob's app gets the invitation, then no sync until he is in the space and in newer rooms. It
  // asks for as many rooms as it knew: the space is not among them, and Synapse later sends only
  // what changed since the invitation, without the space's rooms.
  await bob.proxy.syncsIdle();
  const syncs = bob.proxy.hold(/\/sync(\?|$)/);
  await alice.matrix.invite(spaceId, bob.user.userId);
  await expect(roomRow(bob.app.page, spaceId)).toBeVisible();
  await expect.poll(() => syncs.waiting()).toBeGreaterThan(0);
  await bob.matrix.join(spaceId);
  for (const id of roomIds) await bob.matrix.join(id);
  await bob.matrix.createRoom({ name: "Newest", preset: "private_chat" });
  syncs.release();

  // Its rooms are in the space's own list, and offered when leaving it.
  await openSpace(bob.app, spaceId);
  for (const id of roomIds) await expect(roomRow(bob.app.page, id)).toBeVisible();
  const dialog = await startLeaving(bob.app, spaceId);
  await dialog.getByRole("radio", { name: /^Choose/ }).click();
  for (const name of [/Rota/, /Seeds swap/]) await expect(dialog.getByRole("checkbox", { name })).toBeVisible();
});

test("[8] leaving all its rooms keeps the room where Bob is the only admin", async ({ aliceApp: alice, bobApp: bob }) => {
  const { spaceId, roomIds, outside } = await bobInASpace(alice, bob);
  // Bob made a room that the space lists, and nobody else runs it.
  const mine = await bob.matrix.createRoom({ name: "Bob's allotment", preset: "private_chat" });
  await alice.matrix.setState(spaceId, "m.space.child", mine, { via: ["hearth.test"] });
  await expect(roomRow(bob.app.page, mine)).toBeVisible({ timeout: 30_000 });

  const dialog = await startLeaving(bob.app, spaceId);
  await dialog.getByRole("radio", { name: /^Leave all its rooms/ }).click();
  await expect(dialog.getByText("You're the only admin")).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /Bob's allotment/ })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Leave space and 3 rooms", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(spaceButton(bob.app.page, spaceId)).toHaveCount(0);

  expect(await membershipsOf(alice, bob, [spaceId, ...roomIds])).toEqual(["leave", "leave", "leave", "leave"]);
  expect(await bob.matrix.membership(mine)).toBe("join");
  expect(await bob.matrix.membership(outside)).toBe("join");
  await bob.app.page.getByRole("button", { name: "Rooms", exact: true }).click();
  await expect(roomRow(bob.app.page, mine)).toBeVisible();
});
