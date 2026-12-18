// What the Rust side sends back, read from its source, and what src/lib/api.ts
// says it receives. Both are plain text here: a struct that derives `Serialize`
// on one side, an object type on the other, paired through the command that
// returns it. A field one side has and the other lacks, one that may be null
// on one side only, or a list on one side only, is a mismatch.
import { blank, matching, splitTop, type Command } from "./contract";

export type RustField = { name: string; type: string; absentable: boolean };
export type RustStruct = { module: string; name: string; fields: RustField[]; flattened: string[] };

/** What a type says once wrappers are taken off: `Option<Vec<Foo>>` is Foo, a list, nullable. */
export type Shape = {
  /** The type's own name, or null for a primitive, an inline type, a union of literals. */
  name: string | null;
  /** The module in front of the name (`crate::spaces::Foo`), if written. */
  module: string | null;
  primitive: "string" | "number" | "boolean" | null;
  nullable: boolean;
  list: boolean;
  map: boolean;
  /** The text of an inline object type (TypeScript only). */
  inline: string | null;
};
const plain = (): Shape => ({ name: null, module: null, primitive: null, nullable: false, list: false, map: false, inline: null });

// --- Rust ---

const STRING = /^(?:String|str|char|PathBuf|Path|OsString)$/;
const NUMBER = /^(?:[ui](?:8|16|32|64|128|size)|f32|f64)$/;
const LIST = /^(?:Vec|VecDeque|BTreeSet|HashSet)$/;
const MAP = /^(?:HashMap|BTreeMap)$/;
const WRAPPER = /^(?:Box|Arc|Rc|Cow)$/;

/** `Option<Vec<crate::a::Foo>>`: Foo in module a, a list, nullable. */
export function rustShape(type: string): Shape {
  const shape = plain();
  let rest = type.trim();
  for (;;) {
    rest = rest.replace(/^&\s*(?:'\w+\s+)?(?:mut\s+)?/, "").trim();
    const generic = /^([\w:]+)\s*<(.*)>$/s.exec(rest);
    if (generic) {
      const head = generic[1].split("::").pop()!;
      const args = splitTop(generic[2]).filter((a) => !a.startsWith("'"));
      if (head === "Option") {
        shape.nullable = true;
        rest = args[0];
      } else if (WRAPPER.test(head)) rest = args[0];
      else if (LIST.test(head)) {
        shape.list = true;
        rest = args[0];
      } else if (MAP.test(head)) {
        shape.map = true;
        rest = args[1];
      } else return shape; // some generic type of ours: not read
      continue;
    }
    const slice = /^\[(.*)\]$/s.exec(rest);
    if (slice) {
      shape.list = true;
      rest = slice[1];
      continue;
    }
    break;
  }
  const path = rest.split("::");
  const name = path.pop()!.trim();
  if (STRING.test(name)) shape.primitive = "string";
  else if (NUMBER.test(name)) shape.primitive = "number";
  else if (name === "bool") shape.primitive = "boolean";
  else if (/^\w+$/.test(name)) {
    shape.name = name;
    shape.module = path.filter((p) => !["crate", "super", "self"].includes(p)).pop() ?? null;
  }
  return shape;
}

const caseOf = (rule: string | null, field: string): string => {
  if (!rule || rule === "snake_case") return field;
  if (rule === "camelCase") return field.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  throw new Error(`serde(rename_all = "${rule}") is not read by shapes.ts`);
};

const attributes = (text: string) => [...text.matchAll(/#\[((?:[^\[\]]|\[[^\]]*\])*)\]/g)].map((m) => m[1]);

/** The structs of one Rust file that derive `Serialize` and have named fields. */
export function parseStructs(source: string, module: string): RustStruct[] {
  const text = blank(source);
  const found: RustStruct[] = [];
  for (const head of text.matchAll(/\bstruct\s+(\w+)\s*\{/g)) {
    // Its attributes sit between the end of the item before and here.
    const before = text.slice(0, head.index);
    const edge = Math.max(before.lastIndexOf("}"), before.lastIndexOf(";"), before.lastIndexOf("{"));
    const own = attributes(before.slice(edge + 1));
    if (!own.some((a) => /^derive\(.*\bSerialize\b/s.test(a))) continue;
    const rule = own.map((a) => /^serde\(.*\brename_all\s*=\s*"(\w+)"/s.exec(a)?.[1]).find(Boolean) ?? null;
    const open = head.index! + head[0].length - 1;
    const fields: RustField[] = [];
    const flattened: string[] = [];
    for (const part of splitTop(text.slice(open + 1, matching(text, open)))) {
      const marks = attributes(part).filter((a) => a.startsWith("serde"));
      const decl = /(?:pub(?:\([^)]*\))?\s+)?(\w+)\s*:\s*(.+)$/s.exec(part.replace(/#\[(?:[^\[\]]|\[[^\]]*\])*\]/g, "").trim());
      if (!decl) continue;
      const mark = marks.join(" ");
      if (/\bskip\b|\bskip_serializing\b(?!_if)/.test(mark)) continue;
      const type = decl[2].trim().replace(/\s+/g, " ");
      if (/\bflatten\b/.test(mark)) flattened.push(type);
      else {
        const renamed = /\brename\s*=\s*"([^"]*)"/.exec(mark)?.[1];
        fields.push({
          name: renamed ?? caseOf(rule, decl[1]),
          type,
          absentable: /\bskip_serializing_if\b/.test(mark),
        });
      }
    }
    found.push({ module, name: head[1], fields, flattened });
  }
  return found;
}

/** `use a::b::Foo;`, `use a::{b::Foo, c::Bar};`: the module in front of each imported name. */
export function parseUses(source: string): Record<string, string> {
  const text = blank(source);
  const modules: Record<string, string> = {};
  const walk = (prefix: string[], tree: string) => {
    for (const item of splitTop(tree)) {
      const group = /^(.*?)::\{(.*)\}$/s.exec(item) ?? (item.startsWith("{") ? ["", "", item.slice(1, -1)] : null);
      if (group) {
        walk([...prefix, ...group[1].split("::").filter(Boolean)], group[2]);
        continue;
      }
      const [path, alias] = item.split(/\s+as\s+/);
      const parts = [...prefix, ...path.split("::").map((p) => p.trim())].filter(Boolean);
      const name = alias?.trim() ?? parts[parts.length - 1];
      if (parts.length > 1) modules[name] = parts[parts.length - 2];
    }
  };
  for (const use of text.matchAll(/\buse\s+([^;]+);/g)) walk([], use[1].trim());
  return modules;
}

/** Every Rust struct that serializes, found again by name from the file that mentions it. */
export class RustTypes {
  private all: RustStruct[];
  private uses: Record<string, Record<string, string>> = {};

  constructor(files: Record<string, string>) {
    const module = (path: string) => path.split("/").pop()!.replace(/\.rs$/, "");
    this.all = Object.entries(files).flatMap(([path, text]) => parseStructs(text, module(path)));
    for (const [path, text] of Object.entries(files)) this.uses[module(path)] = parseUses(text);
  }

  /** The struct `shape` names, seen from `from`; null when there is none or not exactly one. */
  find(shape: Shape, from: string): RustStruct | null {
    if (!shape.name) return null;
    const named = this.all.filter((s) => s.name === shape.name);
    const module = shape.module ?? (named.some((s) => s.module === from) ? from : this.uses[from]?.[shape.name]);
    const here = module ? named.filter((s) => s.module === module) : named;
    return here.length === 1 ? here[0] : null;
  }

  /** Fields as the frontend gets them: `#[serde(flatten)]` folded in. */
  fields(struct: RustStruct): RustField[] {
    const inner = struct.flattened.flatMap((type) => {
      const found = this.find(rustShape(type), struct.module);
      if (!found) throw new Error(`${struct.name}: cannot read the flattened ${type}`);
      return this.fields(found);
    });
    return [...struct.fields, ...inner];
  }
}

// --- TypeScript ---

export type TsField = { name: string; type: string; optional: boolean };

/** `text` without comments, string contents kept. */
function uncomment(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    if (text[i] === '"' || text[i] === "'" || text[i] === "`") {
      const quote = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== quote) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else out += text[i++];
  }
  return out;
}

/** Split at `sep` where no bracket is open. */
function splitAt(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i = text.indexOf('"', i + 1);
      continue;
    }
    if (c === ">" && text[i - 1] === "=") continue;
    if ("([{<".includes(c)) depth++;
    else if (")]}>".includes(c)) depth--;
    else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The members of `{ a: string; b?: X[] }`. */
export function tsMembers(body: string): TsField[] {
  const inner = body.trim().replace(/^\{/, "").replace(/\}$/, "");
  return splitAt(inner.replace(/\n/g, ";"), ";")
    .flatMap((m) => splitAt(m, ","))
    .map((member) => {
      const decl = /^(?:readonly\s+)?(?:"([^"]+)"|(\w+))(\?)?\s*:\s*(.+)$/s.exec(member);
      if (!decl) throw new Error(`cannot read the member "${member}"`);
      return { name: decl[1] ?? decl[2], optional: !!decl[3], type: decl[4].trim() };
    });
}

/** The `export type Name = ...;` declarations of a TypeScript file, comments removed. */
export function parseTsTypes(source: string): Record<string, string> {
  const text = uncomment(source);
  const types: Record<string, string> = {};
  for (const head of text.matchAll(/\bexport\s+type\s+(\w+)\s*=\s*/g)) {
    const from = head.index! + head[0].length;
    // The declaration ends at the first `;` outside brackets.
    let depth = 0;
    let end = from;
    for (; end < text.length; end++) {
      const c = text[end];
      if (c === '"') end = text.indexOf('"', end + 1);
      else if (c === ">" && text[end - 1] === "=") continue;
      else if ("([{<".includes(c)) depth++;
      else if (")]}>".includes(c)) depth--;
      else if (c === ";" && depth === 0) break;
    }
    types[head[1]] = text.slice(from, end).trim();
  }
  return types;
}

/** What `invoke<T>("cmd", ...)` says command `cmd` hands back. */
export function parseInvokeTypes(source: string): Record<string, string> {
  const text = uncomment(source);
  const types: Record<string, string> = {};
  for (const call of text.matchAll(/\binvoke\s*</g)) {
    const open = call.index! + call[0].length - 1;
    const close = matching(text, open);
    const name = /^\s*\(\s*"([a-z0-9_]+)"/.exec(text.slice(close + 1, close + 200));
    if (name) types[name[1]] = text.slice(open + 1, close).trim();
  }
  return types;
}

/** `Array<X>`, `X[]`, `X | null`, `Record<string, X>`: the name and what wraps it. */
export function tsShape(type: string): Shape {
  const shape = plain();
  let rest = type.trim();
  for (;;) {
    rest = rest.replace(/^readonly\s+/, "").trim();
    const parts = splitAt(rest, "|");
    if (parts.length > 1) {
      const kept = parts.filter((p) => p !== "null" && p !== "undefined");
      if (kept.length < parts.length) shape.nullable = true;
      if (kept.length === 1) {
        rest = kept[0];
        continue;
      }
      return shape; // a union of literals, or of several types
    }
    if (rest.startsWith("(") && matching(rest, 0) === rest.length - 1) {
      rest = rest.slice(1, -1).trim();
      continue;
    }
    const list = /^(.*)\[\]$/s.exec(rest);
    if (list) {
      shape.list = true;
      rest = list[1].trim();
      continue;
    }
    const generic = /^(\w+)\s*<(.*)>$/s.exec(rest);
    if (generic?.[1] === "Array") {
      shape.list = true;
      rest = splitAt(generic[2], ",")[0];
      continue;
    }
    if (generic?.[1] === "Record") {
      shape.map = true;
      rest = splitAt(generic[2], ",")[1];
      continue;
    }
    break;
  }
  if (rest.startsWith("{")) shape.inline = rest;
  else if (/^(?:string)$/.test(rest) || /^"/.test(rest)) shape.primitive = "string";
  else if (rest === "number") shape.primitive = "number";
  else if (rest === "boolean") shape.primitive = "boolean";
  else if (/^\w+$/.test(rest)) shape.name = rest;
  return shape;
}

/** The fields of an object type, `A & { ... }` and `Record<Keys, X> & ...` folded in; null if it is not an object. */
export function tsFields(types: Record<string, string>, body: string, seen = new Set<string>()): TsField[] | null {
  const parts = splitAt(body, "&");
  const fields: TsField[] = [];
  for (const part of parts) {
    if (part.startsWith("{")) fields.push(...tsMembers(part));
    else if (/^Record\s*</.test(part)) {
      const [keys, value] = splitAt(part.slice(part.indexOf("<") + 1, part.lastIndexOf(">")), ",");
      const names = types[keys] ? splitAt(types[keys], "|").map((k) => /^"(.*)"$/.exec(k)?.[1]) : [];
      if (!names.length || names.some((n) => n === undefined)) return null;
      fields.push(...names.map((name) => ({ name: name!, optional: false, type: value })));
    } else if (/^\w+$/.test(part) && types[part] && !seen.has(part)) {
      const inner = tsFields(types, types[part], new Set([...seen, part]));
      if (!inner) return null;
      fields.push(...inner);
    } else return null;
  }
  return fields;
}

// --- Comparing ---

export type Pairing = {
  /** Mismatches, one sentence each. */
  problems: string[];
  /** Pairs not compared because one side could not be read: "command: what". */
  unread: string[];
  /** How many structs were compared against an object type. */
  compared: number;
};

/**
 * Hold what each command hands back to what api.ts says it receives. Only
 * commands whose Rust type is a struct that serializes are compared; the rest
 * (strings, lists of strings, `Value`, enums) have no fields to differ in.
 */
export function comparePayloads(
  commands: (Command & { module: string })[],
  rust: RustTypes,
  invoked: Record<string, string>,
  declared: Record<string, string>,
): Pairing {
  const out: Pairing = { problems: [], unread: [], compared: 0 };

  const pair = (where: string, struct: RustStruct, tsBody: string, depth: number) => {
    let ts: TsField[] | null;
    try {
      ts = tsFields(declared, tsBody);
    } catch (e) {
      out.unread.push(`${where}: ${(e as Error).message}`);
      return;
    }
    if (!ts) {
      out.unread.push(`${where}: ${struct.name} against a type that is not an object`);
      return;
    }
    out.compared++;
    const fields = rust.fields(struct);
    const label = `${where} (${struct.module}::${struct.name})`;
    for (const f of fields) if (!ts.some((t) => t.name === f.name)) out.problems.push(`${label}: Rust sends "${f.name}", api.ts has no such field`);
    for (const t of ts) if (!fields.some((f) => f.name === t.name)) out.problems.push(`${label}: api.ts expects "${t.name}", Rust does not send it`);
    for (const f of fields) {
      const t = ts.find((x) => x.name === f.name);
      if (!t) continue;
      const r = rustShape(f.type);
      const s = tsShape(t.type);
      if (r.list !== s.list) out.problems.push(`${label}: "${f.name}" is ${r.list ? "a list" : "not a list"} in Rust and ${s.list ? "a list" : "not a list"} in api.ts`);
      if (r.map !== s.map) out.problems.push(`${label}: "${f.name}" is ${r.map ? "a map" : "not a map"} in Rust and ${s.map ? "a map" : "not a map"} in api.ts`);
      // A field that may be left out serializes as absent: `?:` or null both fit.
      const mayBeNone = r.nullable || f.absentable;
      const tsNone = s.nullable || t.optional;
      if (mayBeNone !== tsNone) out.problems.push(`${label}: "${f.name}" ${mayBeNone ? "may" : "may not"} be null in Rust and ${tsNone ? "may" : "may not"} in api.ts`);
      if (r.primitive && s.primitive && r.primitive !== s.primitive) out.problems.push(`${label}: "${f.name}" is a ${r.primitive} in Rust and a ${s.primitive} in api.ts`);
      // The same field one level down, when both sides are objects.
      const inner = depth < 4 ? rust.find(r, struct.module) : null;
      const body = s.inline ?? (s.name && declared[s.name]) ?? null;
      if (inner && body) pair(`${where}.${f.name}`, inner, body, depth + 1);
      else if (inner) out.unread.push(`${where}.${f.name}: ${inner.name} against ${t.type}`);
    }
  };

  for (const command of commands) {
    if (!command.ret || !(command.name in invoked)) continue;
    const sent = rustShape(command.ret);
    const struct = rust.find(sent, command.module);
    const ts = tsShape(invoked[command.name]);
    if (!struct) {
      // A string, a number, a list of them: nothing to differ in but the wrapping.
      if (sent.primitive) {
        out.compared++;
        const same = (rust: unknown, front: unknown, what: string) =>
          rust === front || out.problems.push(`${command.name}: ${what} differs, Rust ${command.ret} against api.ts ${invoked[command.name]}`);
        same(sent.primitive, ts.primitive, "the kind of value");
        same(sent.list, ts.list, "being a list");
        same(sent.map, ts.map, "being a map");
        same(sent.nullable, ts.nullable, "being null");
      }
      continue;
    }
    const body = ts.inline ?? (ts.name && declared[ts.name]) ?? null;
    if (!body) out.unread.push(`${command.name}: ${struct.name} against ${invoked[command.name]}`);
    else {
      if (rustShape(command.ret).list !== ts.list) out.problems.push(`${command.name}: Rust returns ${rustShape(command.ret).list ? "a list" : "one"}, api.ts expects ${ts.list ? "a list" : "one"}`);
      pair(command.name, struct, body, 0);
    }
  }
  return out;
}
