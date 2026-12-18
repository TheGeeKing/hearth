import { expect, type Locator, type Page } from "@playwright/test";
import type { App } from "./app";
import { MatrixError, type Event, type Matrix } from "./server";

/** What a person does in the window, in the words the window has. */

/** The row of a room in the sidebar. */
export const roomRow = (page: Page, roomId: string): Locator => page.locator(`[data-room-id="${roomId}"]`);

/** Open a room from the sidebar and wait for its composer. */
export async function openRoom(app: App, roomId: string): Promise<void> {
  const row = roomRow(app.page, roomId);
  // A fresh start shows the direct messages: rooms are under the rail's "Rooms".
  if ((await row.count()) === 0) await app.page.getByRole("button", { name: "Rooms", exact: true }).click();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.click();
  await expect(composer(app.page)).toBeVisible();
}

export const composer = (page: Page): Locator => page.getByPlaceholder(/^Message [#@]/);

/** A message of the timeline with this text. */
export const message = (page: Page, text: string): Locator =>
  page.locator(".message", { has: page.locator(".message-body", { hasText: text }) });

/** Type a message in the open room and send it with Enter. */
export async function sendMessage(app: App, text: string): Promise<void> {
  const box = composer(app.page);
  await box.click();
  await box.fill(text);
  await box.press("Enter");
}

/** Make a room through the sidebar's menu. Returns once the room is open. */
export async function createRoomInUi(app: App, name: string, options: { encrypted?: boolean } = {}): Promise<void> {
  const { page } = app;
  await page.locator(".room-list").click({ button: "right", position: { x: 4, y: 4 } });
  await page.getByRole("menuitem", { name: "New room" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Room name").fill(name);
  const box = dialog.getByRole("checkbox", { name: /End-to-end encrypted/ });
  if (options.encrypted !== undefined) await box.setChecked(options.encrypted);
  await dialog.getByRole("button", { name: "Create room" }).click();
  await expect(page.getByRole("heading", { name }).first()).toBeVisible({ timeout: 30_000 });
}

/** Invite a person to the open room from the header's button, by their ID. */
export async function inviteInUi(app: App, userId: string): Promise<void> {
  const { page } = app;
  await page.getByTitle("Invite people").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Search people").fill(userId);
  await dialog.getByRole("option", { name: new RegExp(userId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first().click();
  await dialog.getByRole("button", { name: /^Invite/ }).click();
  await expect(page.getByText(/^Invited /)).toBeVisible();
  // The window may close itself once everybody is invited.
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Done" }).click();
}

/** Accept the invitation shown for a room, opened from the sidebar. */
export async function acceptInUi(app: App, roomId: string): Promise<void> {
  await roomRow(app.page, roomId).click();
  await app.page.getByRole("button", { name: "Accept" }).click();
  await expect(composer(app.page)).toBeVisible({ timeout: 30_000 });
}

/** The events of a room that carry a message: plain or encrypted. */
export async function messageEvents(matrix: Matrix, roomId: string, sender?: string): Promise<Event[]> {
  const all = await matrix.messages(roomId);
  return all.filter((e) => (e.type === "m.room.message" || e.type === "m.room.encrypted") && (!sender || e.sender === sender));
}

/** How many events of a room carry exactly this text (plain rooms only). */
export async function countBody(matrix: Matrix, roomId: string, body: string): Promise<number> {
  return (await messageEvents(matrix, roomId)).filter((e) => e.content.body === body).length;
}

export { MatrixError };

/**
 * A room of this person, made over HTTP, with encryption when asked. The
 * app finds it by itself through its sync; `openRoom` shows it.
 */
export async function makeRoom(matrix: Matrix, name: string, encrypted: boolean): Promise<string> {
  return matrix.createRoom({
    name,
    preset: "private_chat",
    initial_state: encrypted
      ? [{ type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } }]
      : [],
  });
}

/** Wait until the homeserver has `count` message events from `sender` that match `has` (all of them when omitted). */
export async function waitForEvents(
  matrix: Matrix,
  roomId: string,
  sender: string,
  count: number,
  has?: (e: Event) => boolean,
): Promise<Event[]> {
  let found: Event[] = [];
  await expect
    .poll(async () => (found = (await messageEvents(matrix, roomId, sender)).filter((e) => !has || has(e))).length, {
      message: `events of ${sender} on the homeserver`,
    })
    .toBe(count);
  return found;
}

/** Mute a room until it is turned back on, from its row's menu. */
export async function muteInUi(app: App, roomId: string): Promise<void> {
  await roomRow(app.page, roomId).click({ button: "right" });
  await app.page.getByRole("menuitem", { name: /^Notifications/ }).click();
  await app.page.getByRole("menuitem", { name: /^Mute for/ }).click();
  await app.page.getByRole("menuitem", { name: "Until I turn it back on" }).click();
  await expect(app.page.getByRole("menu")).toHaveCount(0);
}
