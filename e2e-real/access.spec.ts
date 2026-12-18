import type { Page } from "@playwright/test";
import { expect, test, type Person } from "./fixtures";
import type { Matrix } from "./server";
import { acceptInUi, homeRow, makeSpace, openRoom, openSpace, roomRow } from "./ui";

/** The membership events of a person in a room, oldest first, as the homeserver keeps them. */
async function memberEvents(matrix: Matrix, roomId: string, userId: string) {
  return (await matrix.messages(roomId)).filter((e) => e.type === "m.room.member" && e.state_key === userId);
}

/** Open the window that joins by address and lists public rooms. */
async function openExplore(page: Page) {
  await page.getByRole("button", { name: "Explore public rooms" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Join or explore rooms" })).toBeVisible();
  return dialog;
}

/**
 * A space of Alice's with a room that takes requests to join, Bob in the space and Alice's window on
 * that room. (The homeserver lists rooms in its public directory only after a while, and the space's
 * home is where a person who is in the space asks to join.)
 */
async function knockSetup(alice: Person, bob: Person) {
  const { spaceId, roomIds } = await makeSpace(alice.matrix, "Club house", [{ name: "Members only", access: "knock" }]);
  const [room] = roomIds;
  await alice.matrix.invite(spaceId, bob.user.userId);
  await bob.matrix.join(spaceId);
  await openRoom(alice.app, room);
  await openSpace(bob.app, spaceId);
  return { spaceId, room };
}

/** Ask to join from the row of the space's home, with a reason. */
async function askToJoin(app: Person["app"], reason: string) {
  const row = homeRow(app.page, "Members only");
  await row.getByRole("button", { name: "Ask to join" }).click();
  await row.getByLabel("Why you'd like to join").fill(reason);
  await row.getByRole("button", { name: "Send request" }).click();
  await expect(row.getByRole("button", { name: "Requested" })).toBeVisible({ timeout: 30_000 });
}

test("[10] a member of the space joins a restricted room from the space's home, with no invitation", async ({
  aliceApp: alice,
  bobApp: bob,
}) => {
  const { spaceId, roomIds } = await makeSpace(alice.matrix, "Village", [{ name: "Fete committee" }]);
  const [room] = roomIds;
  await alice.matrix.invite(spaceId, bob.user.userId);
  await bob.matrix.join(spaceId);
  expect(await alice.matrix.membership(room, bob.user.userId)).toBe("absent");

  await openSpace(bob.app, spaceId);
  await homeRow(bob.app.page, "Fete committee").getByRole("button", { name: "Join" }).click();
  await expect(homeRow(bob.app.page, "Fete committee").getByRole("button", { name: "Open" })).toBeVisible();

  // The server: a join that the space's members are let in by, and no invitation on the way.
  expect(await alice.matrix.membership(room, bob.user.userId)).toBe("join");
  const events = await memberEvents(alice.matrix, room, bob.user.userId);
  expect(events.map((e) => e.content.membership)).toEqual(["join"]);
  expect(events[0].content.join_authorised_via_users_server).toBe(alice.user.userId);
});

test("[10] somebody outside the space cannot join its restricted room", async ({ aliceApp: alice, bobApp: bob }) => {
  const { roomIds } = await makeSpace(alice.matrix, "Village", [{ name: "Fete committee" }]);
  const [room] = roomIds;
  const dialog = await openExplore(bob.app.page);
  await dialog.getByPlaceholder(/#room:server\.org/).fill(room);
  await dialog.getByRole("button", { name: "Join", exact: true }).first().click();
  await expect(dialog.locator("p.error")).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(roomRow(bob.app.page, room)).toHaveCount(0);

  // The homeserver agrees, and nothing was recorded.
  await expect(bob.matrix.join(room)).rejects.toMatchObject({ status: 403 });
  expect(await alice.matrix.membership(room, bob.user.userId)).toBe("absent");
  expect(await memberEvents(alice.matrix, room, bob.user.userId)).toEqual([]);
});

test("[10] a request to join is shown to the room's admin, who lets the person in", async ({ aliceApp: alice, bobApp: bob }) => {
  const { room } = await knockSetup(alice, bob);
  await askToJoin(bob.app, "I bring cake");
  const knock = await alice.matrix.state(room, "m.room.member", bob.user.userId);
  expect(knock).toMatchObject({ membership: "knock", reason: "I bring cake" });

  const { page } = alice.app;
  await expect(page.getByText("1 person asks to join this room.")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Review" }).click();
  const list = page.locator(".join-request-list");
  await expect(list).toContainText(bob.user.userId);
  await expect(list).toContainText("I bring cake");
  await list.getByRole("button", { name: "Let in" }).click();
  await expect.poll(() => alice.matrix.membership(room, bob.user.userId)).toBe("invite");
  await expect(page.getByText(/ask(s)? to join this room/)).toHaveCount(0);

  // The invitation is answered like any other.
  await bob.app.page.getByRole("button", { name: "Direct messages", exact: true }).click();
  await acceptInUi(bob.app, room);
  await expect.poll(() => alice.matrix.membership(room, bob.user.userId)).toBe("join");
});

test("[10] a declined request leaves the person out", async ({ aliceApp: alice, bobApp: bob }) => {
  const { room } = await knockSetup(alice, bob);
  await askToJoin(bob.app, "May I?");

  const { page } = alice.app;
  await page.getByRole("button", { name: "Review" }).click({ timeout: 30_000 });
  await page.locator(".join-request-list").getByRole("button", { name: "Decline" }).click();
  await expect.poll(() => alice.matrix.membership(room, bob.user.userId)).toBe("leave");
  await expect(bob.matrix.join(room)).rejects.toMatchObject({ status: 403 });
  expect(await alice.matrix.membership(room, bob.user.userId)).toBe("leave");
});
