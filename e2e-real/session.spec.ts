import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { addAccount, signedIn, type App } from "./app";
import { expect, test, type Person } from "./fixtures";
import { acceptInUi, composer, makeRoom, message, muteInUi, openRoom, sendMessage } from "./ui";

// The homeserver ends the app's session, in the ways a real one does.

const popup = (app: App) => app.page.getByRole("dialog", { name: "Your session has ended" });

async function signInAgain(app: App, password: string) {
  await popup(app).getByLabel("Password").fill(password);
  await popup(app).getByRole("button", { name: "Sign in again" }).click();
}

const accountsOf = (p: Person) => {
  const dirs = readdirSync(p.root, { recursive: true, encoding: "utf8" });
  return dirs.filter((d) => /(^|[\\/])accounts[\\/][0-9a-f]{16}$/.test(d));
};

test("[session] a removed device signs in again and keeps its keys, history and draft", async ({ aliceApp: alice, bobApp: bob }) => {
  const roomId = await makeRoom(alice.matrix, "Secrets", true);
  await alice.matrix.invite(roomId, bob.user.userId);
  await openRoom(alice.app, roomId);
  await bob.app.page.getByRole("button", { name: "Rooms", exact: true }).click();
  await acceptInUi(bob.app, roomId);
  await sendMessage(alice.app, "before, from alice");
  await expect(message(bob.app.page, "before, from alice")).toBeVisible();
  await sendMessage(bob.app, "before, from bob");
  await expect(message(alice.app.page, "before, from bob")).toBeVisible();
  await composer(alice.app.page).fill("a draft to keep");

  const device = await alice.matrix.appDevice();
  await alice.matrix.removeDevice(device);
  await expect(popup(alice.app)).toBeVisible({ timeout: 60_000 });
  expect(await alice.matrix.hasDeviceKeys(device)).toBe(false);

  await signInAgain(alice.app, "not the password");
  await expect(popup(alice.app).getByText("Wrong password. 4 attempts left.")).toBeVisible();
  await signInAgain(alice.app, alice.user.password);
  await expect(popup(alice.app)).toHaveCount(0, { timeout: 60_000 });

  // The same device, with keys others can encrypt for.
  expect(await alice.matrix.appDevice()).toBe(device);
  expect(await alice.matrix.hasDeviceKeys(device)).toBe(true);
  await openRoom(alice.app, roomId);
  await expect(composer(alice.app.page)).toHaveValue("a draft to keep");
  await expect(message(alice.app.page, "before, from bob")).toBeVisible();
  await sendMessage(bob.app, "after, from bob");
  await expect(message(alice.app.page, "after, from bob")).toBeVisible({ timeout: 60_000 });
  await sendMessage(alice.app, "after, from alice");
  await expect(message(bob.app.page, "after, from alice")).toBeVisible({ timeout: 60_000 });
});

/** The files under the app's folder that hold this text, in either encoding the web view uses. */
function filesWith(root: string, text: string): string[] {
  const needles = [Buffer.from(text, "utf8"), Buffer.from(text, "utf16le")];
  return readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => {
    try {
      const bytes = readFileSync(path.join(root, f));
      return needles.some((n) => bytes.includes(n));
    } catch {
      return false; // a folder, or a file the web view holds
    }
  });
}

test("[session] an unsent draft is on disk only encrypted, and comes back after a restart", async ({ aliceApp: alice }) => {
  const roomId = await makeRoom(alice.matrix, "Secrets", true);
  await openRoom(alice.app, roomId);
  await composer(alice.app.page).fill("zebra-quartz draft");
  await expect.poll(() => readdirSync(alice.root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("drafts.enc")).length).toBe(1);
  await alice.app.quit();
  expect(filesWith(alice.root, "zebra-quartz")).toEqual([]);

  alice.app = await alice.app.relaunch();
  await expect(signedIn(alice.app.page)).toBeVisible({ timeout: 60_000 });
  await openRoom(alice.app, roomId);
  await expect(composer(alice.app.page)).toHaveValue("zebra-quartz draft");
});

test("[session] a refused token is replaced, and the new one survives a restart", async ({ aliceApp: alice }) => {
  const roomId = await makeRoom(alice.matrix, "Garden", false);
  await openRoom(alice.app, roomId);
  const device = await alice.matrix.appDevice();
  alice.proxy.refuseToken();
  await expect(popup(alice.app)).toBeVisible({ timeout: 60_000 });
  await signInAgain(alice.app, alice.user.password);
  await expect(popup(alice.app)).toHaveCount(0, { timeout: 60_000 });
  expect(await alice.matrix.appDevice()).toBe(device);

  await alice.app.quit();
  alice.app = await alice.app.relaunch();
  await expect(signedIn(alice.app.page)).toBeVisible({ timeout: 60_000 });
  await openRoom(alice.app, roomId);
  await alice.matrix.send(roomId, "hello again");
  await expect(message(alice.app.page, "hello again")).toBeVisible();
  await expect(popup(alice.app)).toHaveCount(0);
});

test("[session] a session that ended while the app was closed is announced, and its data deleted on request", async ({ aliceApp: alice }) => {
  const roomId = await makeRoom(alice.matrix, "Garden", false);
  await openRoom(alice.app, roomId);
  await muteInUi(alice.app, roomId);
  const device = await alice.matrix.appDevice();
  await alice.app.quit();
  await alice.matrix.removeDevice(device);

  alice.app = await alice.app.relaunch();
  await expect(popup(alice.app)).toBeVisible({ timeout: 60_000 });
  const settings = path.join(alice.root, readdirSync(alice.root, { recursive: true, encoding: "utf8" }).find((f) => f.endsWith("settings.json"))!);
  expect(readFileSync(settings, "utf8")).toContain(alice.user.userId);
  expect(accountsOf(alice)).toHaveLength(1);

  // Put off, then deleted: nothing goes before the confirmation.
  await popup(alice.app).getByRole("button", { name: "Not now" }).click();
  await alice.app.page.getByRole("button", { name: /Your session has ended/ }).click();
  await popup(alice.app).getByRole("button", { name: "Delete data" }).click();
  expect(accountsOf(alice)).toHaveLength(1);
  await alice.app.page.getByRole("button", { name: "Delete and sign out" }).click();
  await expect(alice.app.page.getByPlaceholder("Homeserver, e.g. matrix.org")).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => accountsOf(alice).length, { message: "account folders left" }).toBe(0);
  expect(existsSync(settings)).toBe(true);
  expect(readFileSync(settings, "utf8")).not.toContain(alice.user.userId);
});

test("[session] an account in the background keeps its data until the user comes back to it", async ({ aliceApp: alice, server }) => {
  const device = await alice.matrix.appDevice();
  const bob = await server.createUser("bob");
  await addAccount(alice.app, alice.proxy, bob);
  await alice.matrix.removeDevice(device);
  await expect(alice.app.page.getByText(`The session of ${alice.user.userId} has ended`)).toBeVisible({ timeout: 60_000 });
  await expect(popup(alice.app)).toHaveCount(0);
  expect(accountsOf(alice)).toHaveLength(2);

  await alice.app.page.getByTitle("Switch account").click();
  await alice.app.page.getByRole("menuitem", { name: new RegExp(alice.user.userId) }).click();
  await expect(popup(alice.app)).toBeVisible({ timeout: 60_000 });
  await signInAgain(alice.app, alice.user.password);
  await expect(popup(alice.app)).toHaveCount(0, { timeout: 60_000 });
  expect(await alice.matrix.appDevice()).toBe(device);
  expect(accountsOf(alice)).toHaveLength(2);
});

test("[session] a sign-in that ends after switching accounts leaves the other one alone", async ({ aliceApp: alice, server }) => {
  const device = await alice.matrix.appDevice();
  const bob = await server.createUser("bob");
  await addAccount(alice.app, alice.proxy, bob);
  const accounts = await alice.app.invoke<{ account_id: string; user_id: string }[]>("list_accounts");
  const idOf = (userId: string) => accounts.find((a) => a.user_id === userId)!.account_id;
  await alice.matrix.removeDevice(device);
  await expect(alice.app.page.getByText(`The session of ${alice.user.userId} has ended`)).toBeVisible({ timeout: 60_000 });

  // The end of the session is known without asking the server again.
  alice.proxy.mode = "offline";
  await alice.app.page.getByTitle("Switch account").click();
  await alice.app.page.getByRole("menuitem", { name: new RegExp(alice.user.userId) }).click();
  await expect(popup(alice.app)).toBeVisible();
  alice.proxy.mode = "online";

  // Alice's sign-in is under way when the user goes to Bob.
  const login = alice.proxy.hold(/\/login$/);
  const accountId = idOf(alice.user.userId);
  const signIn = alice.app.invoke("sign_in_again_password", { accountId, password: alice.user.password });
  await expect.poll(login.waiting).toBe(1);
  await alice.app.invoke("switch_account", { accountId: idOf(bob.userId) });
  login.release();
  await signIn;
  const now = await alice.app.invoke<{ user_id: string; active: boolean }[]>("list_accounts");
  expect(now.find((a) => a.active)?.user_id).toBe(bob.userId);

  // Both work: Alice's new session too.
  expect(await alice.matrix.hasDeviceKeys(device)).toBe(true);
  const back = await alice.app.invoke<{ session_ended: boolean }>("switch_account", { accountId: idOf(alice.user.userId) });
  expect(back.session_ended).toBe(false);
});

test("[session] a sign-in that ends during a sign-out does not bring the account back", async ({ aliceApp: alice }) => {
  const { app, proxy, user } = alice;
  proxy.refuseToken();
  await expect(popup(app)).toBeVisible({ timeout: 60_000 });

  const login = proxy.hold(/\/login$/);
  const logout = proxy.hold(/\/logout$/);
  const [{ account_id: accountId }] = await app.invoke<{ account_id: string }[]>("list_accounts");
  const signIn = app.invoke("sign_in_again_password", { accountId, password: user.password }).then(
    () => "signed in",
    (e) => String(e),
  );
  await expect.poll(login.waiting).toBe(1);
  // The app tells the server about the sign-out, which takes its time.
  const signOut = app.invoke("logout");
  await expect.poll(logout.waiting).toBe(1);
  // The sign-in ends now, and signs itself out again.
  login.release();
  await expect.poll(logout.waiting).toBe(2);
  logout.release();

  expect(await signIn).toContain("signed out meanwhile");
  await signOut;
  expect(await app.invoke("list_accounts")).toEqual([]);
  await expect.poll(() => accountsOf(alice).length, { message: "account folders left" }).toBe(0);
});

test("[session] the data an earlier sign-out left behind is deleted at the next start", async ({ aliceApp: alice }) => {
  const [mine] = accountsOf(alice);
  await alice.app.quit();
  const left = path.join(alice.root, path.dirname(mine), "00000000000000ff");
  mkdirSync(left);
  writeFileSync(path.join(left, "matrix-sdk-state.sqlite3"), "old");
  expect(accountsOf(alice)).toHaveLength(2);

  alice.app = await alice.app.relaunch();
  await expect(signedIn(alice.app.page)).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => accountsOf(alice), { message: "account folders left" }).toEqual([mine]);
});
