// Runs the tests of the real app: builds Hearth with the e2e feature, starts a
// throwaway Synapse (unless E2E_HOMESERVER names one already running), runs
// Playwright against them. On Windows the app is driven through WebView2 (over CDP), on
// Linux through WebKitWebDriver (inside an X server and a session bus: dev/e2e-linux/run.sh).
//
//   pnpm e2e:real [--os-input] [playwright arguments, e.g. smoke]
//   pnpm e2e:real:linux [playwright arguments]   (any host with Docker: builds and runs it all in a container)
//
// --os-input also runs the tests that type real keys (AltGr; Windows only): the window is brought onto the
// screen and takes the keyboard for a few seconds, so hands off it meanwhile.
//
// E2E_SKIP_BUILD=1 reuses the last build. E2E_TARGET_DIR is where cargo builds the app; without it,
// an `e2e` folder in cargo's own target folder. When cargo is configured with one target folder for
// everything (`build.target-dir`), all worktrees then share the compiled libraries.
// To run beside another run: E2E_COMPOSE_PROJECT names the compose project of the homeserver, and
// E2E_SYNAPSE_PORT the port it is published on (default 18008).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
if (args.includes("--os-input")) {
  process.env.HEARTH_E2E_OS_INPUT = "1";
  args.splice(args.indexOf("--os-input"), 1);
}
const inDocker = args.includes("--linux");
const playwrightArgs = args.filter((a) => a !== "--linux");

// No shell, and nothing built from the environment: the local CLIs run through node, by fixed paths in the repo.
const run = (command, args, options = {}) => spawnSync(command, args, { stdio: "inherit", ...options });
const node = (script, args, options = {}) => run(process.execPath, [resolve(script), ...args], options);

const project = process.env.E2E_COMPOSE_PROJECT ? ["-p", process.env.E2E_COMPOSE_PROJECT] : [];
const compose = ["compose", ...project, "-f", "dev/e2e/docker-compose.yml"];
// What the tests are told the homeserver is, when it is on another port than the default.
const testEnv = process.env.E2E_SYNAPSE_PORT
  ? { ...process.env, E2E_HOMESERVER: process.env.E2E_HOMESERVER ?? `http://127.0.0.1:${process.env.E2E_SYNAPSE_PORT}` }
  : process.env;
/**
 * The folder cargo builds into, as its configuration says (`src-tauri/target` when it says nothing).
 * Asked from `src-tauri`, where the build runs: cargo looks for its configuration from there.
 */
function cargoTargetDir() {
  const args = ["metadata", "--no-deps", "--format-version", "1"];
  const { status, stdout } = spawnSync("cargo", args, {
    cwd: resolve("src-tauri"),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 << 20,
  });
  if (status !== 0) throw new Error("cargo metadata failed");
  return JSON.parse(stdout).target_directory;
}

/**
 * Hold the build folder for this process, waiting while another one does. The lock is a named pipe (an
 * abstract socket on Linux) and not a file: the system frees it when its process ends, however it ends.
 */
async function lockFolder(folder) {
  const path = process.platform === "win32" ? resolve(folder).toLowerCase() : resolve(folder);
  const name = `hearth-e2e-${createHash("sha256").update(path).digest("hex").slice(0, 32)}`;
  for (let waiting = false; ; ) {
    const lock = createServer();
    const taken = await new Promise((done, fail) => {
      lock.once("error", (e) => (e.code === "EADDRINUSE" ? done(true) : fail(e)));
      lock.listen(process.platform === "win32" ? `\\\\.\\pipe\\${name}` : `\0${name}`, () => done(false));
    });
    if (!taken) return lock;
    if (!waiting) console.log(`Another checkout is building the app in ${folder}: waiting for it.`);
    waiting = true;
    await new Promise((done) => setTimeout(done, 500));
  }
}

/**
 * Do `work` in a build folder other checkouts use too, one checkout at a time.
 * Cargo takes the app another checkout built there for this one's: when the last build was another's, ours is
 * built anew. The libraries stay.
 */
async function inSharedFolder(targetDir, env, work) {
  mkdirSync(targetDir, { recursive: true });
  const lock = await lockFolder(targetDir);
  try {
    const last = join(targetDir, "e2e-checkout.txt");
    const checkout = resolve(".");
    if (!existsSync(last) || readFileSync(last, "utf8") !== checkout) {
      const clean = run("cargo", ["clean", "-p", "hearth"], { cwd: resolve("src-tauri"), env });
      if (clean.status !== 0) throw new Error("cargo clean failed");
      writeFileSync(last, checkout);
    }
    work();
  } finally {
    lock.close();
  }
}

/** Wait for a homeserver this script did not start: it may still be starting (CI starts it beside the build). */
async function waitForHomeserver(url) {
  const until = Date.now() + 5 * 60_000;
  while (!(await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false))) {
    if (Date.now() > until) throw new Error(`no homeserver answers at ${url}`);
    await new Promise((done) => setTimeout(done, 1000));
  }
}

let started = false;
let status = 1;

try {
  if (inDocker || !process.env.E2E_HOMESERVER) {
    const docker = spawnSync("docker", ["info"], { stdio: "ignore" });
    if (docker.status !== 0) {
      console.error("Start Docker, then run again.");
      process.exit(1);
    }
    // Take the homeserver down at the end only if this run is the one that started it.
    const running = spawnSync("docker", [...compose, "ps", "-q", "synapse"], { encoding: "utf8" }).stdout?.trim();
    started = !running;
    // The Linux container starts it too (it waits for it), but a failure reads better here.
    if (run("docker", [...compose, "up", "-d", "--wait", "synapse"]).status !== 0) throw new Error("the homeserver did not start");
  }

  if (inDocker) {
    // The container reaches the homeserver over the compose network and builds for Linux: it runs this script again.
    status =
      run("docker", [...compose, "--profile", "linux", "run", "--rm", "linux", "sh", "dev/e2e-linux/docker.sh", ...playwrightArgs]).status ?? 1;
  } else {
    if (!process.env.E2E_SKIP_BUILD) {
      const targetDir = process.env.E2E_TARGET_DIR ?? join(cargoTargetDir(), "e2e");
      const env = { ...process.env, CARGO_TARGET_DIR: targetDir };
      const build = () => {
        const { status } = node(
          "node_modules/@tauri-apps/cli/tauri.js",
          [
            "build", "--debug", "--no-bundle", "--features", "e2e", "--config", "src-tauri/tauri.e2e.conf.json",
            "--", "--config", resolve("src-tauri", "e2e-cargo.toml"),
          ],
          { env },
        );
        if (status !== 0) throw new Error("the build failed");
      };

      const own = resolve("src-tauri", "target", "e2e");
      if (process.env.E2E_TARGET_DIR || resolve(targetDir) === own) {
        build();
      } else {
        await inSharedFolder(targetDir, env, () => {
          build();
          // The tests run this checkout's own copy: the next checkout to build replaces the shared one.
          const exe = process.platform === "win32" ? "hearth.exe" : "hearth";
          mkdirSync(join(own, "debug"), { recursive: true });
          copyFileSync(join(targetDir, "debug", exe), join(own, "debug", exe));
        });
      }
    }

    if (process.env.E2E_HOMESERVER) await waitForHomeserver(process.env.E2E_HOMESERVER);

    status =
      (process.platform === "win32"
        ? node("node_modules/@playwright/test/cli.js", ["test", "-c", "playwright.real.config.ts", ...playwrightArgs], { env: testEnv })
        : run("sh", ["dev/e2e-linux/run.sh", ...playwrightArgs], { env: testEnv })
      ).status ?? 1;
  }
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
} finally {
  // `-v` would also drop the Linux build's volumes (the packages, the compiled app): only the homeserver goes.
  if (started) run("docker", [...compose, "--profile", "linux", "down", ...(inDocker ? [] : ["-v"])]);
}
process.exit(status);
