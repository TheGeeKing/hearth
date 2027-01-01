import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "@playwright/test";
import { BAD } from "../e2e/fixtures";
import { expect } from "./expect";
import { appProcesses, browserProcesses, killTree, webviewDiagnostics } from "./platform";
import type { Proxy } from "./proxy";
import type { User } from "./server";
import type { Ui } from "./ui-types";
import { Session, WebDriverUi } from "./webdriver";

export { appProcesses };

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** The binary `pnpm e2e:real` builds (in `src-tauri/target/e2e`, or `E2E_TARGET_DIR`). */
export const EXE =
  process.env.E2E_EXE ??
  path.join(
    process.env.E2E_TARGET_DIR ?? path.join(REPO, "src-tauri", "target", "e2e"),
    "debug",
    process.platform === "win32" ? "hearth.exe" : "hearth",
  );

export type LaunchOptions = {
  /** An empty folder of this test's own: the app keeps everything in it. */
  root: string;
  /** Names the instance; `[a-z0-9-]+`. */
  instance: string;
  /** The app is shown this proxy's address as the homeserver, but the login form is up to the test. */
  proxy?: Proxy;
  /** The time zone the app runs in, e.g. `Europe/Paris`. The machine's when not given. */
  timeZone?: string;
};

export type App = {
  /** The window. Changes after `relaunch`. */
  page: Ui;
  root: string;
  pid: number;
  /** What the page logged that means something is wrong (`BAD` of the browser tests). */
  problems: string[];
  /** The process's own output. */
  logs: () => string;
  /** Quit as the tray's "Quit" does, and wait until the process and its web view are gone. */
  quit(): Promise<void>;
  /** End it as a crash would: this process and its children only. */
  kill(): Promise<void>;
  /** Start again on the same root. The old one must have quit or been killed. */
  relaunch(): Promise<App>;
  /** Call a backend command from the page. */
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
};

const isFree = (port: number) =>
  new Promise<boolean>((done) => {
    const probe = net.createServer().on("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });

const PORTS_PER_WORKER = 500;
let nextPort = Math.floor(Math.random() * PORTS_PER_WORKER);

/**
 * A port to attach to the app on. It is free only until somebody takes it, and the app takes it a while
 * later: every worker has its own range, so that none can attach to the app of another. The ranges are
 * below the ports the system hands out by itself.
 */
async function freePort(): Promise<number> {
  const first = 20_000 + Number(process.env.TEST_PARALLEL_INDEX ?? 0) * PORTS_PER_WORKER;
  for (let i = 0; i < PORTS_PER_WORKER; i++) {
    const port = first + (nextPort++ % PORTS_PER_WORKER);
    if (await isFree(port)) return port;
  }
  throw new Error(`no free port from ${first} to ${first + PORTS_PER_WORKER - 1}`);
}

/** How long to wait for the window to answer over CDP, in seconds (`E2E_ATTACH_TIMEOUT`): a first start on a slow machine creates the web view's profile. */
const ATTACH_TIMEOUT = Math.max(10, Number(process.env.E2E_ATTACH_TIMEOUT) || 90);

const sleep =(ms: number) => new Promise((done) => setTimeout(done, ms));

/** Make the root of a test: the folder, its marker, and the temporary folder the app is given. */
export function prepareRoot(root: string): void {
  mkdirSync(path.join(root, "temp"), { recursive: true });
  writeFileSync(path.join(root, ".hearth-e2e"), "");
}

/** Start one instance and attach to its window: over CDP to WebView2 on Windows, through WebKitWebDriver on Linux. */
export function launch(options: LaunchOptions): Promise<App> {
  // The run's own process number is part of the name: the app's single-instance lock is by name,
  // and a second run on the machine (another checkout, say) must not find the first one's "alice".
  const named = { ...options, instance: `${options.instance}-${process.pid.toString(36)}` };
  return process.platform === "win32" ? launchWindows(named, options) : launchLinux(named, options);
}

async function launchWindows(options: LaunchOptions, asked: LaunchOptions): Promise<App> {
  const { root, instance } = options;
  prepareRoot(root);
  const port = await freePort();
  const temp = path.join(root, "temp");
  const browserArgs = [
    `--remote-debugging-port=${port}`,
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-features=CalculateNativeWinOcclusion",
  ].join(" ");
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Any WebView2 setting of the machine must not reach the app: the window gets its arguments below.
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith("WEBVIEW2_")) delete env[key];
  Object.assign(env, {
    HEARTH_E2E_ROOT: root,
    HEARTH_E2E_INSTANCE: instance,
    TEMP: temp,
    TMP: temp,
    // The window is off screen: it must still be drawn and run as a visible one. The app sets these
    // on its window from `HEARTH_E2E_BROWSER_ARGS` (e2e.rs).
    HEARTH_E2E_BROWSER_ARGS: browserArgs,
    ...(options.timeZone ? { TZ: options.timeZone } : {}),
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
  let lastError = "";
  const started = Date.now();
  const deadline = started + ATTACH_TIMEOUT * 1000;
  let argsChecked = false;
  while (!page && Date.now() < deadline) {
    if (exited) throw new Error(`Hearth exited while starting (${child.exitCode}):\n${logs()}`);
    // Fail fast: a web view that started without the debugging port will never answer on it.
    if (!argsChecked && Date.now() - started > 15_000) {
      const browsers = browserProcesses(root);
      if (browsers.length > 0) {
        argsChecked = true;
        if (!browsers.some((line) => line.includes("--remote-debugging-port"))) {
          const diagnostics = await webviewDiagnostics(root, port);
          child.kill();
          throw new Error(
            `the web view of ${instance} runs without --remote-debugging-port, so it cannot be attached to:\n${browsers.join("\n")}\n${logs()}\n--- WebView2 ---\n${diagnostics}`,
          );
        }
      }
    }
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      page = browser.contexts()[0]?.pages()[0];
      if (!page) {
        lastError = `connected, but no page (${browser.contexts().length} contexts)`;
        await browser.close();
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message.split("\n")[0] : String(e);
      await sleep(200);
    }
    if (browser && !page) await sleep(500);
  }
  if (!page) {
    const diagnostics = await webviewDiagnostics(root, port);
    child.kill();
    throw new Error(
      `could not attach to the window of ${instance} within ${ATTACH_TIMEOUT}s (last error: ${lastError}):\n${logs()}\n--- WebView2 ---\n${diagnostics}`,
    );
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
      if (exited && appProcesses(root).length === 0) return true;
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
        killTree(child.pid, root);
      }
      expect(await gone(30_000), `Hearth ${instance} did not stop`).toBe(true);
    },
    relaunch: () => launch(asked),
  };
  return app;
}

/** A string as one word of a shell script. */
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The home folder an instance on Linux is given, outside its root and gone with it (`removeRoot`): the
 * app must keep its files under the root, so nothing it makes in its home is expected, and the
 * isolation test looks.
 */
export const homeOf = (root: string) => `${root}-home`;

/**
 * Start one instance on Linux and attach to its window through WebKitWebDriver. The driver starts the
 * app through a script of the instance's own: the environment, the log and the process id do not
 * depend on what the driver passes on.
 */
async function launchLinux(options: LaunchOptions, asked: LaunchOptions): Promise<App> {
  const { root, instance } = options;
  prepareRoot(root);
  const home = homeOf(root);
  mkdirSync(home, { recursive: true });
  const files = {
    script: path.join(root, "launch.sh"),
    pid: path.join(root, "hearth.pid"),
    log: path.join(root, "app.log"),
    driver: path.join(root, "driver.log"),
    problems: path.join(root, "problems.log"),
  };
  // The window is never given the focus (so pop-ups show, as they do for a person elsewhere),
  // but the page behaves as the focused one. `exec` keeps the process id the script wrote.
  writeFileSync(
    files.script,
    [
      "#!/bin/sh",
      `export HEARTH_E2E_ROOT=${sh(root)} HEARTH_E2E_INSTANCE=${sh(instance)}`,
      `export TMPDIR=${sh(path.join(root, "temp"))} HOME=${sh(home)}`,
      "export TAURI_WEBVIEW_AUTOMATION=true HEARTH_E2E_PAGE_SCRIPT=1 NO_AT_BRIDGE=1 GDK_BACKEND=x11",
      ...(options.timeZone ? [`export TZ=${sh(options.timeZone)}`] : []),
      `echo $ > ${sh(files.pid)}`,
      `exec ${sh(EXE)} "$@" >> ${sh(files.log)} 2>&1`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  const port = await freePort();
  const driver: ChildProcess = spawn("WebKitWebDriver", [`--port=${port}`, "--host=127.0.0.1"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const driverOutput: string[] = [];
  driver.stdout?.on("data", (d) => driverOutput.push(String(d)));
  driver.stderr?.on("data", (d) => driverOutput.push(String(d)));
  let driverExited = false;
  driver.on("exit", () => (driverExited = true));
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
  const logs = () => `${read(files.log)}${driverOutput.length ? `\n--- WebKitWebDriver ---\n${driverOutput.join("")}` : ""}`;
  const stopDriver = () => {
    if (!driverExited) driver.kill("SIGKILL");
  };

  let session: Session;
  try {
    for (let i = 0; i < 100; i++) {
      if (driverExited) throw new Error("WebKitWebDriver exited");
      if (await fetch(`http://127.0.0.1:${port}/status`).then((r) => r.ok, () => false)) break;
      await sleep(100);
    }
    session = await Session.start(port, files.script);
    for (let i = 0; i < 120; i++) {
      const ready = await session
        .execute<boolean>("return document.readyState === 'complete' && !!document.body && !!window.__TAURI_INTERNALS__")
        .catch(() => false);
      if (ready) break;
      await sleep(500);
    }
  } catch (e) {
    killTree(driverExited ? undefined : driver.pid, root);
    stopDriver();
    throw new Error(`could not attach to the window of ${instance}: ${e instanceof Error ? e.message : e}\n${logs()}`);
  }

  const gone = async (timeout: number) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (appProcesses(root).length === 0) return true;
      await sleep(250);
    }
    return false;
  };

  // What the page reported (see `e2e::plugin`): the errors, and the messages `BAD` takes for wrong.
  const problems = (): string[] =>
    read(files.problems)
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { kind: string; text: string })
      .flatMap(({ kind, text }) => {
        if (kind === "pageerror") return [`pageerror: ${text.split("\n")[0]}`];
        return BAD.test(text) ? [`${kind}: ${text.split("\n")[0].slice(0, 200)}`] : [];
      });

  const app: App = {
    page: new WebDriverUi(session),
    root,
    pid: Number(read(files.pid)) || 0,
    get problems() {
      return problems();
    },
    logs,
    invoke: async (command, args) => {
      const answer = await session.executeAsync<{ value?: unknown; error?: string }>(
        "const [c, a, done] = arguments; window.__TAURI_INTERNALS__.invoke(c, a).then((value) => done({ value }), (e) => done({ error: String((e && e.message) || e) }));",
        [command, args ?? {}],
      );
      if (answer.error !== undefined) throw new Error(answer.error);
      return answer.value as never;
    },
    async quit() {
      // The page dies with the process, so the call may never answer.
      await session
        .executeAsync("const done = arguments[arguments.length - 1]; window.__TAURI_INTERNALS__.invoke('e2e_quit').then(() => done(null), () => done(null));", [], 5_000)
        .catch(() => {});
      const quit = await gone(30_000);
      await session.close();
      stopDriver();
      expect(quit, `Hearth ${instance} did not quit, or left processes behind`).toBe(true);
    },
    async kill() {
      killTree(driverExited ? undefined : driver.pid, root);
      stopDriver();
      expect(await gone(30_000), `Hearth ${instance} did not stop`).toBe(true);
    },
    relaunch: () => launch(asked),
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
export const signedIn = (page: Ui) => page.getByTitle("Settings");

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
