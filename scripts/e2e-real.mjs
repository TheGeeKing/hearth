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
// E2E_SKIP_BUILD=1 reuses the last build. E2E_TARGET_DIR is where cargo builds the app.
// To run beside another run: E2E_COMPOSE_PROJECT names the compose project of the homeserver, and
// E2E_SYNAPSE_PORT the port it is published on (default 18008).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const args = process.argv.slice(2);
if (args.includes("--os-input")) {
  process.env.HEARTH_E2E_OS_INPUT = "1";
  args.splice(args.indexOf("--os-input"), 1);
}
const inDocker = args.includes("--linux");
const playwrightArgs = args.filter((a) => a !== "--linux");

// No shell: `pnpm` is a .cmd shim on Windows, which cannot be spawned without one, so it runs
// through node on the script pnpm itself runs from (`npm_execpath`).
const pnpmScript = /\.[cm]?js$/.test(process.env.npm_execpath ?? "") ? process.env.npm_execpath : undefined;
const run = (command, args, options = {}) =>
  command === "pnpm" && pnpmScript
    ? spawnSync(process.execPath, [pnpmScript, ...args], { stdio: "inherit", ...options })
    : spawnSync(command, args, { stdio: "inherit", ...options });

const project = process.env.E2E_COMPOSE_PROJECT ? ["-p", process.env.E2E_COMPOSE_PROJECT] : [];
const compose = ["compose", ...project, "-f", "dev/e2e/docker-compose.yml"];
// What the tests are told the homeserver is, when it is on another port than the default.
const testEnv = process.env.E2E_SYNAPSE_PORT
  ? { ...process.env, E2E_HOMESERVER: process.env.E2E_HOMESERVER ?? `http://127.0.0.1:${process.env.E2E_SYNAPSE_PORT}` }
  : process.env;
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
      const env = { ...process.env, CARGO_TARGET_DIR: process.env.E2E_TARGET_DIR ?? resolve("src-tauri", "target", "e2e") };
      const build = run(
        "pnpm",
        [
          "tauri", "build", "--debug", "--no-bundle", "--features", "e2e", "--config", "src-tauri/tauri.e2e.conf.json",
          "--", "--config", resolve("src-tauri", "e2e-cargo.toml"),
        ],
        { env },
      );
      if (build.status !== 0) throw new Error("the build failed");
    }

    status =
      (process.platform === "win32"
        ? run("pnpm", ["exec", "playwright", "test", "-c", "playwright.real.config.ts", ...playwrightArgs], { env: testEnv })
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
