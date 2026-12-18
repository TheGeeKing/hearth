import { launch, prepareRoot, signedIn, signIn, webviewProcesses } from "./app";
import { expect, freshRoot, removeRoot, test } from "./fixtures";
import { Proxy } from "./proxy";
import { HOMESERVER } from "./server";
import { readdirSync } from "node:fs";
import path from "node:path";

test("[smoke] sign in through the proxy, quit, and come back signed in", async ({ server }) => {
  const user = await server.createUser("smoke");
  const proxy = await Proxy.start(HOMESERVER);
  const root = freshRoot("smoke");
  prepareRoot(root);
  let app = await launch({ root, instance: "smoke", proxy });
  try {
    // A fresh root shows the login form.
    await expect(app.page.getByPlaceholder("Homeserver, e.g. matrix.org")).toBeVisible();
    // The window is off screen: nothing shows on the screen of the person running the tests.
    const [x, y, visible] = await app.invoke<[number, number, boolean]>("e2e_window");
    expect([x < -10_000, y < -10_000, visible]).toEqual([true, true, true]);
    await signIn(app, proxy, user);
    await expect.poll(() => proxy.syncs, { message: "sync traffic through the proxy" }).toBeGreaterThan(0);
    expect(await app.invoke("list_accounts")).toHaveLength(1);

    // e2e_quit ends the process and leaves no WebView2 of this root behind.
    await app.quit();
    expect(webviewProcesses(root)).toEqual([]);

    // The session comes back from the file credential store.
    expect(readdirSync(path.join(root, "credentials")).length).toBeGreaterThan(0);
    app = await app.relaunch();
    await expect(signedIn(app.page)).toBeVisible({ timeout: 60_000 });
    await expect(app.page.getByPlaceholder("Homeserver, e.g. matrix.org")).toHaveCount(0);
    expect(app.problems).toEqual([]);
  } finally {
    await app.kill().catch(() => {});
    await proxy.close();
    await removeRoot(root);
  }
});
