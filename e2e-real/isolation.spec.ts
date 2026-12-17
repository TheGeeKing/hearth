import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { webviewProcesses } from "./app";
import { expect, test } from "./fixtures";

// The "isolation" project of the config: the other tests only run once this one passes.
test("[isolation] the app keeps its files, its WebView2 profile and its credentials under its own root", async ({
  aliceApp: { app, root },
}) => {
  const inside = (p: string) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);

  const entries = readdirSync(root);
  expect(entries).toEqual(expect.arrayContaining([".hearth-e2e", "credentials", "EBWebView", "temp"]));

  // Signing in stored the session in the file store, not in Credential Manager.
  expect(readdirSync(path.join(root, "credentials")).length).toBeGreaterThan(0);

  // Every WebView2 process of this app has its profile under the root.
  const processes = webviewProcesses(root);
  expect(processes.length).toBeGreaterThan(0);
  for (const line of processes) {
    const profile = /--user-data-dir=("[^"]+"|\S+)/.exec(line)?.[1]?.replace(/"/g, "");
    if (profile) expect(inside(profile), `profile ${profile}`).toBe(true);
  }

  // Its temporary folder is the root's own: Hearth empties `hearth-open` there at start.
  expect(existsSync(path.join(root, "temp"))).toBe(true);
  expect(app.problems).toEqual([]);
});
