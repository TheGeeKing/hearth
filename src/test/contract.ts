// What the Rust side accepts, read from its source, so that both fake backends
// (vitest's `backend`, Playwright's `fake-tauri.js`) refuse a command or an
// argument the real one would not understand. Pure text in, plain data out:
// no Vite, no Node, so that either test runner can load it.

/** One argument of a command, named as the frontend writes it (camelCase). */
export type Param = { name: string; optional: boolean };
/** `raw`: the body is bytes (`tauri::ipc::Request`), the rest travels in headers. */
export type Command = { name: string; params: Param[]; raw: boolean; ret: string | null };
export type Table = Record<string, { params: Param[]; raw: boolean }>;

/** Tauri turns `room_id` into `roomId` for the frontend. */
export const camel = (snake: string) => snake.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Brackets and commas inside a literal, blanked so that they cannot pass for code. */
const defuse = (literal: string) => literal.replace(/[()[\]{}<>,]/g, " ");

/**
 * `text` without comments, and without the brackets and commas inside string
 * and character literals, with the same length so that positions still match.
 * Other characters of a literal stay: `#[cfg(feature = "e2e")]` is still readable.
 */
export function blank(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    let raw: RegExpExecArray | null;
    let char: RegExpExecArray | null;
    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (c === "r" && !/\w/.test(text[i - 1] ?? "") && (raw = /^r(#*)"/.exec(text.slice(i, i + 12)))) {
      // r"..." and r#"..."#: no escapes inside.
      const close = `"${raw[1]}`;
      const end = text.indexOf(close, i + raw[0].length);
      const stop = end < 0 ? text.length : end + close.length;
      out += defuse(text.slice(i, stop));
      i = stop;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += defuse(text.slice(i, j + 1));
      i = j + 1;
    } else if (c === "'" && (char = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'])'/.exec(text.slice(i, i + 12)))) {
      // 'x', '\n', '"': a character, not a lifetime.
      out += defuse(char[0]);
      i += char[0].length;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const OPEN = "([{<";
const CLOSE = ")]}>";

/** Index of the bracket closing the one at `from`, counting depth. `->` and `=>` are not brackets. */
export function matching(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === ">" && (text[i - 1] === "-" || text[i - 1] === "=")) continue;
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c) && --depth === 0) return i;
  }
  return -1;
}

/** Split at the commas that are not inside brackets. */
export function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === ">" && (text[i - 1] === "-" || text[i - 1] === "=")) continue;
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) depth--;
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Arguments the frontend never sends: Tauri fills them in. */
const INJECTED = /^(?:tauri::)?(?:State|AppHandle|Window|WebviewWindow|Webview)\b/;
const RAW = /^(?:tauri::)?ipc::Request\b/;
/** Left out of the contract: only built into the app for the end-to-end tests. */
const E2E_ONLY = /#\[cfg\(\s*feature\s*=\s*"e2e"\s*\)\]/;

/** What a command hands back to the frontend: `T` of `-> CmdResult<T>` or `-> Result<T, E>`, null for `()` or nothing. */
function returned(afterParams: string): string | null {
  const ret = /^\s*->\s*([^{]*?)\s*(?:where\b[^{]*)?\{/.exec(afterParams);
  if (!ret) return null;
  let type = ret[1].replace(/\s+/g, " ");
  const result = /^(?:CmdResult|Result)\s*</.exec(type);
  if (result) {
    const open = result[0].length - 1;
    type = splitTop(type.slice(open + 1, matching(type, open)))[0];
  }
  return type === "()" ? null : type;
}

/** The commands (`#[tauri::command]`) in one Rust source file, except those behind the `e2e` feature. */
export function parseCommands(source: string): Command[] {
  const text = blank(source);
  const commands: Command[] = [];
  for (const attr of text.matchAll(/#\[tauri::command(?:\([^\]]*\))?\]/g)) {
    // The attributes around it, before and after: `#[cfg(feature = "e2e")]` may sit on either side.
    const before = text.slice(0, attr.index);
    // An attribute's content never holds `#[`, so each one can only be matched one way.
    const around = before.match(/(?:#\[(?:[^\n#]|#(?!\[))*\]\s*)*$/)![0];
    const fn = /^(?:\s*#\[(?:[^\n#]|#(?!\[))*\])*\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)\s*(?:<[^(]*>)?\s*\(/.exec(
      text.slice(attr.index! + attr[0].length),
    );
    if (!fn) throw new Error(`#[tauri::command] without a function at offset ${attr.index}`);
    const after = fn[0].slice(0, fn[0].indexOf("fn"));
    if (E2E_ONLY.test(around) || E2E_ONLY.test(after) || /#\[cfg\(test\)\]/.test(around + after)) continue;
    const open = attr.index! + attr[0].length + fn[0].length - 1;
    const close = matching(text, open);
    const params: Param[] = [];
    let raw = false;
    for (const part of splitTop(text.slice(open + 1, close))) {
      const colon = part.indexOf(":");
      if (colon < 0) continue; // `self`, never in a command
      const type = part.slice(colon + 1).trim().replace(/\s+/g, " ");
      if (RAW.test(type)) raw = true;
      else if (!INJECTED.test(type)) {
        const name = part.slice(0, colon).trim().replace(/^(?:mut\s+)/, "");
        params.push({ name: camel(name), optional: /^Option\s*</.test(type) });
      }
    }
    commands.push({ name: fn[1], params, raw, ret: returned(text.slice(close + 1)) });
  }
  return commands;
}

/** The names `tauri::generate_handler![...]` registers, except those behind the `e2e` feature. */
export function parseHandlers(source: string): string[] {
  const text = blank(source);
  const at = text.indexOf("generate_handler![");
  if (at < 0) throw new Error("no generate_handler! in lib.rs");
  const open = text.indexOf("[", at);
  const body = text.slice(open + 1, matching(text, open));
  const names: string[] = [];
  for (const entry of splitTop(body)) {
    if (E2E_ONLY.test(entry)) continue;
    const path = entry.replace(/#\[[^\]]*\]/g, "").trim();
    if (path.startsWith("e2e::")) continue;
    names.push(path.split("::").pop()!);
  }
  return names;
}

/** The commands the frontend invokes by name: `invoke("x")`, `invoke<T>("x", ...)`. */
export function parseInvoked(source: string): string[] {
  const names: string[] = [];
  for (const call of source.matchAll(/\binvoke\s*(<)?/g)) {
    let at = call.index! + call[0].length;
    if (call[1]) {
      const close = matching(source, at - 1);
      if (close < 0) continue;
      at = close + 1;
    }
    const name = /^\s*\(\s*"([a-z0-9_]+)"/.exec(source.slice(at, at + 200));
    if (name) names.push(name[1]);
  }
  return names;
}

export const toTable = (commands: Command[]): Table =>
  Object.fromEntries(commands.map((c) => [c.name, { params: c.params, raw: c.raw }]));

/**
 * What is wrong with calling `cmd` like this, as the real command would see it:
 * unknown command, unknown or missing argument, `null` where no `Option` allows it.
 * `args` is the object `invoke` got, or the bytes of a raw body.
 */
export function check(table: Table, cmd: string, args: unknown): string[] {
  const command = table[cmd];
  if (!command) return [`${cmd} is not a command of the Rust side`];
  if (command.raw) {
    // Android sends the bytes as base64 (`fileBody` in api.ts).
    const base64 = typeof (args as { base64?: unknown } | null | undefined)?.base64 === "string";
    return base64 || args instanceof Uint8Array || args instanceof ArrayBuffer ? [] : [`${cmd} takes raw bytes as its body`];
  }
  const given = (args ?? {}) as Record<string, unknown>;
  if (typeof given !== "object" || given instanceof Uint8Array) return [`${cmd} takes an object of arguments`];
  const problems: string[] = [];
  const known = new Set(command.params.map((p) => p.name));
  // An argument that is `undefined` is dropped by JSON, so the Rust side never sees it.
  for (const key of Object.keys(given)) {
    if (given[key] !== undefined && !known.has(key)) problems.push(`${cmd} has no argument "${key}"`);
  }
  for (const p of command.params) {
    if (!p.optional && (given[p.name] === undefined || given[p.name] === null)) {
      problems.push(`${cmd} needs "${p.name}"${given[p.name] === null ? ", not null" : ""}`);
    }
  }
  return problems;
}
