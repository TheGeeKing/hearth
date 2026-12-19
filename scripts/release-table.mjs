// Adds (or refreshes) a download table in a release's notes: one row per OS,
// one column per CPU architecture, each cell linking the matching assets.
// Usage: node scripts/release-table.mjs <tag>   (needs `gh`, GH_TOKEN, GH_REPO)
import { execFileSync } from "node:child_process";

const tag = process.argv[2];
if (!tag) throw new Error("usage: release-table.mjs <tag>");

const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" });
const release = JSON.parse(gh("release", "view", tag, "--json", "body,assets,url"));

const ARCHES = ["x86_64", "arm64"];
// Each rule: [row, arch, label, filename pattern]. Patterns are matched against
// the asset names tauri-action and the Android job upload.
const RULES = [
  ["Windows", "x86_64", "Installer (.exe)", /_x64-setup\.exe$/],
  ["Linux: Debian, Ubuntu", "x86_64", ".deb", /_amd64\.deb$/],
  ["Linux: Fedora, RHEL, openSUSE", "x86_64", ".rpm", /\.x86_64\.rpm$/],
  ["Linux: any distro", "x86_64", "AppImage", /_amd64\.AppImage$/],
  ["Android", "x86_64", "APK", /_android_x86_64\.apk$/],
  ["Android", "arm64", "APK", /_android_arm64\.apk$/],
];

const cells = new Map();
for (const [os, arch, label, re] of RULES) {
  const asset = release.assets.find((a) => re.test(a.name));
  if (!asset) continue;
  const key = `${os}|${arch}`;
  cells.set(key, [...(cells.get(key) ?? []), `[${label}](https://github.com/${process.env.GH_REPO}/releases/download/${tag}/${asset.name})`]);
}

const oses = [...new Set(RULES.map((r) => r[0]))];
const rows = oses.map((os) => {
  const row = ARCHES.map((arch) => (cells.get(`${os}|${arch}`) ?? ["—"]).join(" · "));
  return `| **${os}** | ${row.join(" | ")} |`;
});
const table = [
  "## Downloads",
  "",
  `| | ${ARCHES.join(" | ")} |`,
  `|---|${ARCHES.map(() => "---").join("|")}|`,
  ...rows,
].join("\n");

const START = "<!-- downloads:start -->";
const END = "<!-- downloads:end -->";
const block = `${START}\n${table}\n${END}`;
const re = new RegExp(`${START}[\\s\\S]*?${END}`);
const body = re.test(release.body)
  ? release.body.replace(re, block)
  : `${release.body.trimEnd()}\n\n${block}\n`;

gh("release", "edit", tag, "--notes", body);
console.log(table);
