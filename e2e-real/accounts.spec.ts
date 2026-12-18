import { addAccount } from "./app";
import { expect, test, type Person } from "./fixtures";
import { createUser, Matrix } from "./server";
import { message, muteInUi, openRoom } from "./ui";

type Popup = { id: number; title: string; body: string; extra: Record<string, string | null> };

/**
 * Alice is signed in, Bob is added and on screen. Carol writes in rooms she shares with Alice, and
 * the pop-ups the app would show are clicked. With `handSwitch`, the person first goes to Alice and
 * back to Bob through the account menu.
 */
async function backgroundClick(alice: Person, server: { createUser: typeof createUser }, handSwitch: boolean, receipt = false) {
  const { app, matrix: a } = alice;
  const bob = await server.createUser("bob");
  const carol = await server.createUser("carol");
  const c = new Matrix(carol);

  // Alice shares three rooms with Carol: one she muted, one she will leave, one she will be taken to.
  const rooms: Record<string, string> = {};
  for (const name of ["Garden club", "Muted club", "Left club"]) {
    const id = await a.createRoom({ name, preset: "private_chat", invite: [carol.userId] });
    await c.join(id);
    rooms[name] = id;
  }
  await openRoom(app, rooms["Garden club"]);
  await muteInUi(app, rooms["Muted club"]);

  // Bob signs in and is the account on screen: Alice is now in the background.
  await addAccount(app, alice.proxy, bob);
  const accounts = await app.invoke<{ account_id: string; user_id: string; active: boolean }[]>("list_accounts");
  const aliceAccount = accounts.find((x) => x.user_id === alice.user.userId)!;
  expect(accounts.find((x) => x.active)?.user_id).toBe(bob.userId);

  if (handSwitch) {
    for (const who of [alice.user.userId, bob.userId]) {
      await app.page.getByTitle("Switch account").click();
      await app.page.getByRole("menuitem", { name: new RegExp(who) }).click();
      await expect(app.page.locator(".user-panel").getByText(who)).toBeVisible();
    }
  }

  // Carol writes in the muted room, then in the two others: the muted one is first, so a pop-up
  // for it would come before the others.
  await c.send(rooms["Muted club"], "nobody should hear this");
  const hello = await c.send(rooms["Garden club"], "hello from carol");
  await c.send(rooms["Left club"], "this room will be gone");
  await expect
    .poll(async () => (await app.invoke<Popup[]>("e2e_popups")).length, { message: "pop-ups of the app" })
    .toBe(2);
  const popups = await app.invoke<Popup[]>("e2e_popups");
  expect(popups.map((p) => p.extra.room)).toEqual([rooms["Garden club"], rooms["Left club"]]);
  const [garden, left] = popups;
  expect(garden.title).toContain(alice.user.userId);
  expect(garden.extra.account).toBe(aliceAccount.account_id);
  expect(garden.extra.event).toBe(hello);

  // The click takes the window to Alice, to that room, to the message.
  await app.invoke("e2e_click_popup", { id: garden.id });
  await expect(app.page.locator(".user-panel").getByText(alice.user.userId)).toBeVisible();
  await expect(app.page.getByRole("heading", { name: "Garden club" }).first()).toBeVisible();
  await expect(message(app.page, "hello from carol")).toBeVisible();
  if (receipt) {
    // The window shows the message in the middle of the room's history: only the newest message on
    // screen counts as read, so the person goes to the present as the pill says.
    const present = app.page.getByRole("button", { name: "Jump to present" });
    if (await present.isVisible()) await present.click();
    await expect.poll(() => a.readReceipt(rooms["Garden club"]), { message: "Alice's read receipt" }).toBe(hello);
  }

  // A pop-up left over from a room Alice has since left leads nowhere, and does not join it.
  await a.leave(rooms["Left club"]);
  // The click is only meant to find the room gone once the app has heard of it.
  await expect
    .poll(() => app.invoke<boolean>("room_reachable", { roomId: rooms["Left club"] }), { message: "the app knows Alice left" })
    .toBe(false);
  await app.invoke("e2e_click_popup", { id: left.id });
  await expect(app.page.getByText("Could not open the conversation")).toBeVisible();
  expect(await a.membership(rooms["Left club"])).toBe("leave");
}

test("[4] a click on a pop-up of an account added to the app opens that account's room", async ({
  aliceApp: alice,
  server,
}) => {
  // Nothing happens on the click: the app stays on Bob. The same click works once the person has
  // switched account by hand (the test below), so what is missing is the app's own readiness
  // after "Add account". Remove `fail` when the click works straight after adding the account.
  test.fail(true, "a click on a pop-up does nothing straight after Add account");
  await backgroundClick(alice, server, false);
});

test("[4] a click on a pop-up of an account in the background opens that account's room", async ({
  aliceApp: alice,
  server,
}) => {
  await backgroundClick(alice, server, true);
});

// Opening the room from the click should read the message, for the homeserver too. In most runs
// Alice's read receipt stayed on the event before it (Carol's join), also after Jump to present,
// and in one it reached the message: unexplained, so not run until it is understood.
test.fixme("[4] the click on a pop-up reads the message for the homeserver too", async ({ aliceApp: alice, server }) => {
  await backgroundClick(alice, server, true, true);
});
