import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { BAD } from "../e2e/fixtures";
import type { Proxy } from "./proxy";
import type { User } from "./server";

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** The binary `pnpm e2e:real` builds (`CARGO_TARGET_DIR=src-tauri/target/e2e`). */
export const EXE = process.env.E2E_EXE ?? path.join(REPO, "src-tauri", "target", "e2e", "debug", "hearth.exe");

export type LaunchOptions = {
  /** An empty folder of this test's own: the app keeps everything in it. */
  root: string;
  /** Names the instance; `[a-z0-9-]+`. */
  instance: string;
  /** The app is shown this proxy's address as the homeserver, but the login form is up to the test. */
  proxy?: Proxy;
};

export type App = {
  /** The window. Changes after `relaunch`. */
  page: Page;
  root: string;
  pid: number;
  /** What the page logged that means something is wrong (`BAD` of the browser tests). */
  problems: string[];
  /** The process's own output. */
  logs: () => string;
  /** Quit as the tray's "Quit" does, and wait until the process and its WebView2 are gone. */
  quit(): Promise<void>;
  /** End it as a crash would: this process and its children only. */
  kill(): Promise<void>;
  /** Start again on the same root. The old one must have quit or been killed. */
  relaunch(): Promise<App>;
  /** Call a backend command from the page. */
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
};

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = net.createServer().on("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => done(port));
    });
  });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The command lines of the WebView2 processes whose profile is under `root`. */
export function webviewProcesses(root: string): string[] {
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | " +
    "Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($env:E2E_ROOT.ToLower()) } | " +
    "ForEach-Object { $_.CommandLine }";
  const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, E2E_ROOT: root },
    encoding: "utf8",
  });
  return out.split(/\r?\n/).filter(Boolean);
}

/** Make the root of a test: the folder, its marker, and the temporary folder the app is given. */
export function prepareRoot(root: string): void {
  mkdirSync(path.join(root, "temp"), { recursive: true });
  writeFileSync(path.join(root, ".hearth-e2e"), "");
}

/** Start one instance and attach to its window. */
export async function launch(options: LaunchOptions): Promise<App> {
  // The run's own process number is part of the name: the app's single-instance lock is by name,
  // and a second run on the machine (another checkout, say) must not find the first one's "alice".
  const instance = `${options.instance}-${process.pid.toString(36)}`;
  const { root } = options;
  prepareRoot(root);
  const port = await freePort();
  const temp = path.join(root, "temp");
  const env: NodeJS.ProcessEnv = { ...process.env };
  // The test's own arguments replace any the machine sets for WebView2.
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith("WEBVIEW2_")) delete env[key];
  Object.assign(env, {
    HEARTH_E2E_ROOT: root,
    HEARTH_E2E_INSTANCE: instance,
    TEMP: temp,
    TMP: temp,
    // The window is off screen: it must still be drawn and run as a visible one.
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
      `--remote-debugging-port=${port}`,
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-features=CalculateNativeWinOcclusion",
    ].join(" "),
  });
  const output: string[] = [];
  const child: ChildProcess = spawn(EXE, [], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
  child.stdout?.on("data", (d) => output.push(String(d)));
  child.stderr?.on("data", (d) => output.push(String(d)));
  let exited = false;
  child.on("exit", () => (exited = true));
  const logs = () => output.join("");

  let browser: Browser | undefined;
  let page: Page | undefined;
  for (let i = 0; i < 90 && !page; i++) {
    if (exited) throw new Error(`Hearth exited while starting (${child.exitCode}):\n${logs()}`);
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      page = browser.contexts()[0]?.pages()[0];
      if (!page) await browser.close();
    } catch {
      await sleep(1000);
    }
    if (browser && !page) await sleep(500);
  }
  if (!page) {
    child.kill();
    throw new Error(`could not attach to the window of ${instance}:\n${logs()}`);
  }
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (BAD.test(m.text())) problems.push(`${m.type()}: ${m.text().split("\n")[0].slice(0, 200)}`);
  });
  await page.waitForLoadState("domcontentloaded");
  // The window sits off screen and is not given the focus (tauri.e2e.conf.json), but the page
  // behaves as the focused one of a person at the screen: `document.hasFocus()` is what the app
  // reads receipts by.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });

  const gone = async (timeout: number) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (exited && webviewProcesses(root).length === 0) return true;
      await sleep(250);
    }
    return false;
  };

  const app: App = {
    page,
    root,
    pid: child.pid ?? 0,
    problems,
    logs,
    invoke: (command, args) =>
      page.evaluate(([c, a]) => (window as any).__TAURI_INTERNALS__.invoke(c, a), [command, args ?? {}] as const) as Promise<never>,
    async quit() {
      // The page dies with the process, so the call never answers.
      await page.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke("e2e_quit")).catch(() => {});
      await browser?.close().catch(() => {});
      expect(await gone(30_000), `Hearth ${instance} did not quit, or left WebView2 behind`).toBe(true);
    },
    async kill() {
      await browser?.close().catch(() => {});
      if (!exited && child.pid) {
        // Only the process this run started, and what it started.
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      }
      expect(await gone(30_000), `Hearth ${instance} did not stop`).toBe(true);
    },
    relaunch: () => launch(options),
  };
  return app;
}

/** The login form's labels, as the page has them. */
const LOGIN = {
  server: "Homeserver, e.g. matrix.org",
  username: "Username",
  password: "Password",
};

/** What shows when a session is signed in: the user panel's settings button. */
export const signedIn = (page: Page) => page.getByTitle("Settings");

/** Sign in through the login form, with the proxy's address as the homeserver. */
export async function signIn(app: App, proxy: Proxy, user: User): Promise<void> {
  const { page } = app;
  await page.getByPlaceholder(LOGIN.server).fill(proxy.url);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByPlaceholder(LOGIN.username).fill(user.username);
  await page.getByPlaceholder(LOGIN.password).fill(user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(signedIn(page)).toBeVisible({ timeout: 60_000 });
}

/**
 * Add another account to a running app: the user panel's "Switch account"
 * menu, "Add account", then the same login form. The new account becomes the active one.
 */
export async function addAccount(app: App, proxy: Proxy, user: User): Promise<void> {
  const { page } = app;
  await page.getByTitle("Switch account").click();
  await page.getByRole("menuitem", { name: "Add account" }).click();
  await page.getByPlaceholder(LOGIN.server).fill(proxy.url);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByPlaceholder(LOGIN.username).fill(user.username);
  await page.getByPlaceholder(LOGIN.password).fill(user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(user.userId).first()).toBeVisible({ timeout: 60_000 });
}
