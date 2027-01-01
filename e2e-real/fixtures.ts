import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test as base, type TestInfo } from "@playwright/test";
import { homeOf, launch, signIn, type App } from "./app";
import { expect } from "./expect";
import { Proxy } from "./proxy";
import { createUser, HOMESERVER, Matrix, type User } from "./server";

export { expect };

/** One person in a test: an account, the network between the app and the homeserver, and the app. */
export type Person = {
  user: User;
  /** The same account over plain HTTP, straight to the homeserver. */
  matrix: Matrix;
  proxy: Proxy;
  app: App;
  /** The folder the app lives in. */
  root: string;
};

/** A folder of the system's temporary folder of the test run (not the app's `TEMP`). */
export const freshRoot = (name: string) => mkdtempSync(path.join(os.tmpdir(), `hearth-e2e-${name}-`));

/**
 * Remove a root, trying again while Windows still holds a file of a process that is ending
 * (WebView2's download service keeps a temporary file for a while). A folder that stays
 * is only a leftover in the system's temporary folder: it never fails a test.
 */
export async function removeRoot(root: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      rmSync(root, { recursive: true, force: true });
      rmSync(homeOf(root), { recursive: true, force: true });
      return;
    } catch {
      await new Promise((done) => setTimeout(done, 500));
    }
  }
  console.warn(`could not remove ${root}`);
}

/**
 * Run a test as one person: an app signed in as a new account through the
 * login form. At the end the app is ended, its files removed, and the test
 * fails if the page logged something wrong. The app's own output is attached
 * to a failed test.
 */
async function asPerson(name: string, use: (p: Person) => Promise<void>, info: TestInfo, timeZone?: string) {
  const user = await createUser(name);
  const proxy = await Proxy.start(HOMESERVER);
  const root = freshRoot(name);
  let app: App | undefined;
  let me: Person | undefined;
  try {
    app = await launch({ root, instance: name, proxy, timeZone });
    await signIn(app, proxy, user);
    me = { user, matrix: new Matrix(user), proxy, app, root };
    await use(me);
    // The test restarts the app with `me.app = await me.app.relaunch()`: look at the current one.
    expect(me.app.problems, "console problems").toEqual([]);
  } finally {
    app = me?.app ?? app;
    if (app && info.status !== info.expectedStatus) {
      await info.attach(`${name}-app.log`, { body: app.logs(), contentType: "text/plain" });
    }
    await app?.kill().catch(() => {});
    await proxy.close();
    await removeRoot(root);
  }
}

type Fixtures = {
  /** The time zone the apps run in (`test.use`), instead of the machine's: CI machines are in UTC. */
  timeZone: string | undefined;
  /** The homeserver's address, and a way to make accounts on it. */
  server: { url: string; createUser: typeof createUser };
  aliceApp: Person;
  bobApp: Person;
};

export const test = base.extend<Fixtures>({
  timeZone: [undefined, { option: true }],
  server: async ({}, use) => {
    await use({ url: HOMESERVER, createUser });
  },
  aliceApp: async ({ timeZone }, use, info) => asPerson("alice", use, info, timeZone),
  bobApp: async ({ timeZone }, use, info) => asPerson("bob", use, info, timeZone),
});
