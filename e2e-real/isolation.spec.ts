import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { appProcesses, homeOf } from "./app";
import { expect, test } from "./fixtures";

// The "isolation" project of the config: the other tests only run once this one passes.
test("[isolation] the app keeps its files, its web view's profile and its credentials under its own root", async ({
  aliceApp: { app, root },
}) => {
  const inside = (p: string) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);

  const entries = readdirSync(root);
  expect(entries).toEqual(expect.arrayContaining([".hearth-e2e", "credentials", "temp"]));

  // Signing in stored the session in the file store, not in Credential Manager or the keyring.
  expect(readdirSync(path.join(root, "credentials")).length).toBeGreaterThan(0);

  const processes = appProcesses(root);
  expect(processes.length).toBeGreaterThan(0);
  if (process.platform === "win32") {
    expect(entries).toContain("EBWebView");
    // Every WebView2 process of this app has its profile under the root.
    for (const line of processes) {
      const profile = /--user-data-dir=("[^"]+"|\S+)/.exec(line)?.[1]?.replace(/"/g, "");
      if (profile) expect(inside(profile), `profile ${profile}`).toBe(true);
    }
  } else {
    // The app was given an empty home folder of its own: whatever WebKit or the app keep in the
    // places a home holds, they would have left it there instead of under the root.
    const home = homeOf(root);
    const left: string[] = [];
    for (const place of [".local/share", ".config", ".cache"]) {
      const dir = path.join(home, place);
      if (existsSync(dir)) left.push(...readdirSync(dir).map((e) => path.join(place, e)));
    }
    expect(left.filter((e) => /hearth|thegeeking|webkit/i.test(e)), "files in the home folder").toEqual([]);
  }

  // Its temporary folder is the root's own: Hearth empties `hearth-open` there at start.
  expect(existsSync(path.join(root, "temp"))).toBe(true);
  expect(app.problems).toEqual([]);
});
