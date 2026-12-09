import { test, expect, openApp, fake } from "./fixtures";

test("boots to the chat with the room list and no console problems", async ({ app }) => {
  await openApp(app);
  await app.getByRole("button", { name: "Garden Club" }).click();
  await expect(app.getByText("general", { exact: true }).first()).toBeVisible();
  expect(await fake.calls(app, "restore_session")).toHaveLength(1);
});
