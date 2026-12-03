// Downloads the pinned Element Call "embedded" build into src-tauri/element-call
// (not committed). Run once after cloning: `pnpm fetch:call`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const VERSION = "0.29.0";
const INTEGRITY =
  "sha512-xngVo9Ki5kodpttRXosmgXz3ptChR7j0PkP87A9kHHYCrqYAdybrnXy59CnnZCaQtZ/wX0+YQ4wVWoRO78asiw==";
const target = resolve("src-tauri", "element-call");
const marker = join(target, ".version");

if (existsSync(marker) && readFileSync(marker, "utf8").trim() === VERSION) {
  console.log(`Element Call ${VERSION} already in place.`);
  process.exit(0);
}

const work = mkdtempSync(join(tmpdir(), "element-call-"));
try {
  const name = execFileSync(
    "npm",
    ["pack", `@element-hq/element-call-embedded@${VERSION}`, "--silent"],
    { cwd: work, encoding: "utf8", shell: true },
  )
    .trim()
    .split(/\r?\n/)
    .pop();
  const tgz = join(work, name);
  const digest = "sha512-" + createHash("sha512").update(readFileSync(tgz)).digest("base64");
  if (digest !== INTEGRITY) throw new Error(`Element Call download does not match its pinned hash (${digest})`);
  execFileSync("tar", ["-xzf", name], { cwd: work });
  rmSync(target, { recursive: true, force: true });
  cpSync(join(work, "package", "dist"), target, { recursive: true });
  for (const f of ["LICENSE-AGPL-3.0", "LICENSE-COMMERCIAL"]) cpSync(join(work, "package", f), join(target, f));
  const fs = await import("node:fs");
  fs.writeFileSync(marker, VERSION);
  console.log(`Element Call ${VERSION} ready in src-tauri/element-call`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
