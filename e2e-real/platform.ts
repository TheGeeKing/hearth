import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

/** What differs between the operating systems in how an instance's processes are found and ended. */

/**
 * The ids of the processes of the instance whose root is `root` (Linux): those that were given it,
 * the `started` ones (what this run started), and their children.
 */
function linuxPids(root: string, started: number[] = []): number[] {
  const mark = `HEARTH_E2E_ROOT=${root}\0`;
  const parent = new Map<number, number>();
  const marked: number[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      // "pid (comm) S ppid ...": the name may hold spaces and parentheses, so cut after the last one.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      parent.set(pid, Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
      if (readFileSync(`/proc/${pid}/environ`, "latin1").includes(mark)) marked.push(pid);
    } catch {
      // gone, or not ours
    }
  }
  const found = new Set([...marked, ...started.filter((pid) => parent.has(pid))]);
  // WebKit's own processes may not keep the environment: they are the app's children.
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of parent) {
      if (!found.has(pid) && found.has(ppid)) {
        found.add(pid);
        grew = true;
      }
    }
  }
  return [...found];
}

/** The command lines of the processes of an instance that are left: the app and its web view. */
export function appProcesses(root: string): string[] {
  if (process.platform === "win32") {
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
  return linuxPids(root).map((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "latin1").split("\0").join(" ").trim();
    } catch {
      return String(pid);
    }
  });
}

/**
 * The command lines of the browser processes (not the renderers and helpers: no `--type=`) of the
 * instance whose root is `root` (Windows). Empty when there is none yet.
 */
export function browserProcesses(root: string): string[] {
  return appProcesses(root).filter((line) => !line.includes("--type="));
}

/**
 * End a process this run started and what it started, as a crash would. `pid` is that process, still
 * running (a number that ended could belong to another process by now); on Linux what carries the
 * instance's `root` goes too. Nothing else.
 */
export function killTree(pid: number | undefined, root: string): void {
  if (process.platform === "win32") {
    if (pid) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  for (const target of linuxPids(root, pid ? [pid] : [])) {
    try {
      process.kill(target, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

/**
 * What explains a window that could not be attached to (Windows): the WebView2 runtime, what
 * answers on the debugging `port`, and the web view processes of this instance (or all, if none
 * carries `root`). Never throws: it is read in a failure.
 */
export async function webviewDiagnostics(root: string, port: number): Promise<string> {
  const lines: string[] = [];
  const ask = async (route: string) => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(3000) });
      return `${r.status} ${(await r.text()).slice(0, 1500)}`;
    } catch (e) {
      return `no answer (${e instanceof Error ? e.message : e})`;
    }
  };
  lines.push(`GET :${port}/json/version -> ${await ask("/json/version")}`);
  lines.push(`GET :${port}/json/list -> ${await ask("/json/list")}`);
  if (process.platform !== "win32") return lines.join("\n");
  const script = [
    "$ErrorActionPreference = 'Continue'",
    "'runtime: ' + ((Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}','HKLM:\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | ForEach-Object { $_.pv }) -join ' ')",
    "'listening: ' + ((Get-NetTCPConnection -State Listen -LocalPort $env:E2E_PORT -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.OwningProcess)\" }) -join ' ')",
    "$all = @(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe' OR Name='hearth.exe'\")",
    "$mine = @($all | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($env:E2E_ROOT.ToLower()) })",
    "'processes: ' + $all.Count + ', of this instance: ' + $mine.Count",
    "($(if ($mine.Count) { $mine } else { $all }) | Select-Object -First 8 | ForEach-Object { \"$($_.ProcessId) $($_.Name) $($_.CommandLine)\" })",
  ].join("; ");
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, E2E_ROOT: root, E2E_PORT: String(port) },
      encoding: "utf8",
      timeout: 30_000,
    });
    lines.push(out.trim().slice(0, 6000));
  } catch (e) {
    lines.push(`diagnostics failed: ${e instanceof Error ? e.message : e}`);
  }
  return lines.join("\n");
}
