import { signedIn } from "./app";
import { expect, test } from "./fixtures";
import { acceptInUi, createRoomInUi, inviteInUi, message, messageEvents, openRoom, sendMessage } from "./ui";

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
