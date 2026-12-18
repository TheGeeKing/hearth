import { signedIn, type App } from "./app";
import { expect, test, type Person } from "./fixtures";
import { acceptInUi, createRoomInUi, inviteInUi, makeRoom, message, messageEvents, openRoom, sendMessage, waitForEvents } from "./ui";

test("[1] an encrypted room reads both ways", async ({ aliceApp: alice, bobApp: bob }) => {
  const A = "alpha from alice";
  const B = "beta from bob";
  await createRoomInUi(alice.app, "Secret garden");
  const [roomId] = await alice.matrix.joinedRooms();
  expect(roomId).toBeTruthy();
  await inviteInUi(alice.app, bob.user.userId);
  await acceptInUi(bob.app, roomId);

  await sendMessage(alice.app, A);
  await expect(message(bob.app.page, A)).toBeVisible();
  await sendMessage(bob.app, B);
  await expect(message(alice.app.page, B)).toBeVisible();

  // The server holds encryption, and only ciphertext.
  const encryption = await alice.matrix.state(roomId, "m.room.encryption");
  expect(encryption?.algorithm).toBe("m.megolm.v1.aes-sha2");
  const events = await messageEvents(alice.matrix, roomId);
  expect(events.map((e) => [e.type, e.sender])).toEqual([
    ["m.room.encrypted", alice.user.userId],
    ["m.room.encrypted", bob.user.userId],
  ]);
  for (const e of events) expect(e.content.algorithm).toBe("m.megolm.v1.aes-sha2");
  const everything = JSON.stringify(await alice.matrix.messages(roomId));
  expect(everything).not.toContain(A);
  expect(everything).not.toContain(B);
  // Nor did either app put the text on the wire in the clear.
  for (const who of [alice, bob]) {
    expect(who.proxy.sends.length).toBeGreaterThan(0);
    for (const s of who.proxy.sends) {
      expect(s.type).toBe("m.room.encrypted");
      expect(s.body).toBe("");
    }
  }

  // Both can read, and nobody sees a message they cannot decrypt.
  for (const who of [alice, bob]) {
    await expect(message(who.app.page, A)).toBeVisible();
    await expect(message(who.app.page, B)).toBeVisible();
    await expect(who.app.page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  }

  // Bob starts again and still reads what was said before.
  await bob.app.quit();
  bob.app = await bob.app.relaunch();
  await expect(signedIn(bob.app.page)).toBeVisible({ timeout: 60_000 });
  await openRoom(bob.app, roomId);
  await expect(message(bob.app.page, A)).toBeVisible();
  await expect(message(bob.app.page, B)).toBeVisible();
  await expect(bob.app.page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

/** A room of Alice's, made over HTTP, open in her window. */
async function openedRoom(alice: Person, name: string, encrypted: boolean) {
  const roomId = await makeRoom(alice.matrix, name, encrypted);
  await openRoom(alice.app, roomId);
  return roomId;
}

const notSent = (app: App, text: string) => message(app.page, text).getByText("Not sent");

for (const encrypted of [false, true]) {
  const kind = encrypted ? "encrypted" : "plain";

  test(`[2] a message sent offline goes once on Retry (${kind} room)`, async ({ aliceApp: alice }) => {
    const { app, proxy, matrix, user } = alice;
    const roomId = await openedRoom(alice, "Retries", encrypted);
    const mine = async (text: string) =>
      (await messageEvents(matrix, roomId, user.userId)).filter((e) => encrypted || e.content.body === text);

    // The network is gone: the message stays in the window, not sent, and the server has nothing.
    proxy.mode = "offline";
    await sendMessage(app, "while offline");
    await expect(notSent(app, "while offline")).toBeVisible({ timeout: 60_000 });
    expect(await mine("while offline")).toHaveLength(0);

    // Back online, a double click on Retry sends it once.
    proxy.mode = "online";
    await message(app.page, "while offline").getByRole("button", { name: "Retry" }).dblclick();
    await waitForEvents(matrix, roomId, user.userId, 1, (e) => encrypted || e.content.body === "while offline");
    await expect(notSent(app, "while offline")).toHaveCount(0);

    // Only after a later message can "never twice" be told: the server has had time to show a double.
    await sendMessage(app, "sentinel");
    await waitForEvents(matrix, roomId, user.userId, encrypted ? 2 : 1, (e) => encrypted || e.content.body === "sentinel");
    expect(await mine("while offline")).toHaveLength(encrypted ? 2 : 1);
    expect(proxy.sends.filter((s) => s.status === 200)).toHaveLength(2);
    await expect(message(app.page, "while offline")).toHaveCount(1);
    await expect(app.page.getByText("Not sent")).toHaveCount(0);
  });

  test(`[2] a message whose reply was lost goes once on Retry (${kind} room)`, async ({ aliceApp: alice }) => {
    const { app, proxy, matrix, user } = alice;
    const roomId = await openedRoom(alice, "Lost replies", encrypted);
    const mine = async (text: string) =>
      (await messageEvents(matrix, roomId, user.userId)).filter((e) => encrypted || e.content.body === text);

    // The message reaches the server, but nothing comes back to the app, not even the sync.
    proxy.mode = "lose-send-replies";
    await sendMessage(app, "reply lost");
    await expect(notSent(app, "reply lost")).toBeVisible({ timeout: 60_000 });
    expect(await mine("reply lost")).toHaveLength(1);
    expect(proxy.sends[0]?.forwarded).toBe(true);
    expect(proxy.sends[0]?.status).toBe(200);

    // Retrying must not send it a second time.
    proxy.mode = "online";
    await message(app.page, "reply lost").getByRole("button", { name: "Retry" }).click();
    await expect(notSent(app, "reply lost")).toHaveCount(0);
    expect(new Set(proxy.sends.map((s) => s.txnId)).size).toBe(1);

    await sendMessage(app, "sentinel");
    await waitForEvents(matrix, roomId, user.userId, encrypted ? 2 : 1, (e) => encrypted || e.content.body === "sentinel");
    expect(await mine("reply lost")).toHaveLength(encrypted ? 2 : 1);
    await expect(message(app.page, "reply lost")).toHaveCount(1);
  });
}

// After a message was retried once, a later send that fails stays "sending" in the window, with no
// Retry: the SDK's log says "Timeline item not found, can't update send state" (seen in a plain room).
// The same loss in a room where nothing failed before does show Not sent (the test above).
test("[2] a second failed send in the same room shows Not sent", async ({ aliceApp: alice }) => {
  test.fail(true, "the window keeps a second failed send as sending: the SDK cannot find its timeline item");
  const { app, proxy, matrix, user } = alice;
  const roomId = await openedRoom(alice, "Twice", false);
  proxy.mode = "offline";
  await sendMessage(app, "first try");
  await expect(notSent(app, "first try")).toBeVisible({ timeout: 60_000 });
  proxy.mode = "online";
  await message(app.page, "first try").getByRole("button", { name: "Retry" }).click();
  await waitForEvents(matrix, roomId, user.userId, 1);
  proxy.mode = "lose-send-replies";
  await sendMessage(app, "second try");
  await expect(notSent(app, "second try")).toBeVisible({ timeout: 60_000 });
});
