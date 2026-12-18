// Runs the tests of the real app: builds Hearth with the e2e feature, starts a
// throwaway Synapse (unless E2E_HOMESERVER names one already running), runs
// Playwright against them. Windows only: the app is driven through WebView2.
//
//   pnpm e2e:real [--os-input] [playwright arguments, e.g. smoke]
//
// --os-input also runs the tests that type real keys (AltGr): the window is brought onto the
// screen and takes the keyboard for a few seconds, so hands off it meanwhile.
//
// E2E_SKIP_BUILD=1 reuses the last build.
// To run beside another run: E2E_COMPOSE_PROJECT names the compose project of the homeserver, and
// E2E_SYNAPSE_PORT the port it is published on (default 18008).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

if (process.platform !== "win32") {
  console.error("pnpm e2e:real drives the app through WebView2, which only exists on Windows.");
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.includes("--os-input")) {
  process.env.HEARTH_E2E_OS_INPUT = "1";
  args.splice(args.indexOf("--os-input"), 1);
}

const run = (command, args, options = {}) =>
  spawnSync(command, args, { stdio: "inherit", shell: true, ...options });

const project = process.env.E2E_COMPOSE_PROJECT ? ["-p", process.env.E2E_COMPOSE_PROJECT] : [];
const compose = ["compose", ...project, "-f", "dev/e2e/docker-compose.yml"];
// What the tests are told the homeserver is, when it is on another port than the default.
const testEnv = process.env.E2E_SYNAPSE_PORT
  ? { ...process.env, E2E_HOMESERVER: process.env.E2E_HOMESERVER ?? `http://127.0.0.1:${process.env.E2E_SYNAPSE_PORT}` }
  : process.env;
let started = false;
let status = 1;

try {
  if (!process.env.E2E_HOMESERVER) {
    const docker = spawnSync("docker", ["info"], { stdio: "ignore", shell: true });
    if (docker.status !== 0) {
      console.error("Start Docker Desktop, then run again.");
      process.exit(1);
    }
    // Take the homeserver down at the end only if this run is the one that started it.
    const running = spawnSync("docker", [...compose, "ps", "-q"], { encoding: "utf8", shell: true }).stdout?.trim();
    started = !running;
    if (run("docker", [...compose, "up", "-d", "--wait"]).status !== 0) throw new Error("the homeserver did not start");
  }

  if (!process.env.E2E_SKIP_BUILD) {
    const env = { ...process.env, CARGO_TARGET_DIR: resolve("src-tauri", "target", "e2e") };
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
    run("pnpm", ["exec", "playwright", "test", "-c", "playwright.real.config.ts", ...args], { env: testEnv }).status ?? 1;
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
} finally {
  if (started) run("docker", [...compose, "down", "-v"]);
}
process.exit(status);
