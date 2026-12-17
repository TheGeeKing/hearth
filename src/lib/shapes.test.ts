// What the Rust side sends, held to what src/lib/api.ts says it receives.
// Both are read as text (see src/test/shapes.ts): a struct that derives
// `Serialize`, an object type, paired through the command that returns it.
import { describe, expect, it } from "vitest";
import { parseCommands } from "../test/contract";
import { rustSources } from "../test/rust";
import {
  comparePayloads,
  parseInvokeTypes,
  parseStructs,
  parseTsTypes,
  parseUses,
  RustTypes,
  rustShape,
  tsFields,
  tsShape,
} from "../test/shapes";
import apiText from "./api.ts?raw";
import updaterText from "./updater.ts?raw";

const moduleOf = (path: string) => path.split("/").pop()!.replace(/\.rs$/, "");
const commandsOf = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([path, text]) => parseCommands(text).map((c) => ({ ...c, module: moduleOf(path) })));
const run = (files: Record<string, string> = rustSources, api = apiText) =>
  comparePayloads(commandsOf(files), new RustTypes(files), parseInvokeTypes(api + updaterText), parseTsTypes(api));

/** Pairs this reader cannot compare, each with why. A new one fails the test below: read it, or list it here. */
const UNREAD: string[] = [];

describe("what commands return", () => {
  const result = run();

  it("agrees between the Rust structs and the types in api.ts", () => {
    expect(result.problems).toEqual([]);
    expect(result.compared).toBeGreaterThan(100);
  });

  it("leaves no pair unread beyond the ones listed", () => {
    expect(result.unread).toEqual(UNREAD);
  });

  it("notices a field Rust no longer sends, one api.ts lacks, and a changed null or list", () => {
    const file = Object.keys(rustSources).find((p) => p.endsWith("/room_menu.rs"))!;
    const text = rustSources[file];
    // Removed from the Rust struct.
    const dropped = text.replace(/\n\s*can_invite: bool,/, "");
    expect(dropped).not.toBe(text);
    expect(run({ ...rustSources, [file]: dropped }).problems).toEqual([
      expect.stringContaining('api.ts expects "can_invite", Rust does not send it'),
    ]);
    // Removed from the type in api.ts.
    const apiLess = apiText.replace(/\n\s*can_invite: boolean;/, "");
    expect(apiLess).not.toBe(apiText);
    expect(run(rustSources, apiLess).problems).toEqual([expect.stringContaining('Rust sends "can_invite", api.ts has no such field')]);
    // Null on one side only.
    const loose = apiText.replace(/(export type RoomPermissions = \{[^}]*can_pin:) boolean/, "$1 boolean | null");
    expect(loose).not.toBe(apiText);
    expect(run(rustSources, loose).problems).toEqual([expect.stringContaining('"can_pin" may not be null in Rust and may in api.ts')]);
    // A list on one side only.
    const listy = apiText.replace(/(export type RoomPermissions = \{[^}]*can_pin:) boolean/, "$1 boolean[]");
    expect(run(rustSources, listy).problems).toEqual([expect.stringContaining('"can_pin" is not a list in Rust and a list in api.ts')]);
  });
});

describe("the readers", () => {
  it("qualify structs by module: two named RoomPermissions", () => {
    const types = new RustTypes(rustSources);
    const names = (module: string) => types.fields(types.find(rustShape("RoomPermissions"), module)!).map((f) => f.name);
    expect(names("rooms")).toEqual(["can_redact_others", "can_pin", "can_send", "can_react", "can_invite"]);
    expect(names("room_permissions")).toEqual(expect.arrayContaining(["can_edit", "my_level", "send_messages", "space_rooms"]));
  });

  it("read serde renames, skips and flattening", () => {
    const [shape] = parseStructs(
      `#[derive(Debug, Serialize)]
       #[serde(rename_all = "camelCase")]
       pub struct S {
         room_id: String,
         #[serde(rename = "pg-13")] pg: bool,
         #[serde(skip)] hidden: u8,
         #[serde(default, skip_serializing_if = "Option::is_none")] maybe: Option<u8>,
         #[serde(flatten)] rest: Other,
       }
       struct NotSent { x: u8 }`,
      "m",
    );
    expect(shape).toEqual({
      module: "m",
      name: "S",
      fields: [
        { name: "roomId", type: "String", absentable: false },
        { name: "pg-13", type: "bool", absentable: false },
        { name: "maybe", type: "Option<u8>", absentable: true },
      ],
      flattened: ["Other"],
    });
  });

  it("read use statements, grouped or aliased", () => {
    expect(parseUses("use crate::spaces::CreatedRoom;\nuse crate::{a::B, c::{D, E as F}};")).toEqual({
      CreatedRoom: "spaces", B: "a", D: "c", F: "c",
    });
  });

  it("see through wrappers on both sides", () => {
    expect(rustShape("Option<Vec<crate::spaces::Foo>>")).toMatchObject({ name: "Foo", module: "spaces", nullable: true, list: true });
    expect(rustShape("BTreeMap<String, u64>")).toMatchObject({ primitive: "number", map: true });
    expect(tsShape("Foo[] | null")).toMatchObject({ name: "Foo", nullable: true, list: true });
    expect(tsShape("Record<string, number>")).toMatchObject({ primitive: "number", map: true });
    expect(tsShape('"a" | "b"')).toMatchObject({ name: null, primitive: null });
  });

  it("read intersections, Record of a union, and inline types", () => {
    const types = parseTsTypes(`
      export type Key = "a" | "b";
      export type Base = { x: number; /** c */ y?: string[] };
      export type Both = Record<Key, boolean> & Base & { z: { w: string }[] };
    `);
    expect(tsFields(types, types.Both)!.map((f) => f.name)).toEqual(["a", "b", "x", "y", "z"]);
    expect(tsFields(types, types.Key)).toBeNull();
  });
});
