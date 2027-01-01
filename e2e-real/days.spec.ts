import { expect, test } from "./fixtures";
import { makeRoom, message, openRoom } from "./ui";

// An hour ahead of UTC in winter: its midnight is at 23:00 UTC.
test.use({ timeZone: "Europe/Paris" });

test("a new day starts at local midnight, not at midnight UTC", async ({ aliceApp: alice }) => {
  const { app, matrix, proxy } = alice;
  const sent = [
    { text: "late evening", at: "2026-01-14T23:30:00+01:00" },
    { text: "past midnight", at: "2026-01-15T00:15:00+01:00" },
    { text: "past midnight UTC", at: "2026-01-15T01:30:00+01:00" },
  ];
  for (const { text, at } of sent) proxy.sentAt.set(text, Date.parse(at));

  const roomId = await makeRoom(matrix, "Night owls", false);
  for (const { text } of sent) await matrix.send(roomId, text);
  await openRoom(app, roomId);
  await expect(message(app.page, "past midnight UTC")).toBeVisible();

  // The timeline from the first message on, each date divider as "---".
  const shown = async () => {
    const rows = await app.page.locator(".date-divider, .message-body").allInnerTexts();
    const texts = rows.map((row) => sent.find(({ text }) => text === row.trim())?.text ?? "---");
    return texts.slice(texts.indexOf("late evening"));
  };
  await expect.poll(shown).toEqual(["late evening", "---", "past midnight", "past midnight UTC"]);
});
