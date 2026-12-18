// The fake backends are only as good as their agreement with the Rust side.
// These tests read src-tauri/src as text and hold the frontend to it: the
// commands it calls, the arguments it sends, and the fake that stands in for it.
import { describe, expect, it } from "vitest";
import { backend, callHeaders, callsTo, contractProblems, invoke } from "../test/backend";
import { check, parseCommands, parseHandlers, parseInvoked, toTable } from "../test/contract";
import { commandTable, rustSources } from "../test/rust";

const frontend = import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.*", "!../test/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const libRs = rustSources["../../src-tauri/src/lib.rs"];
// tray_mobile.rs stands in for tray.rs on phones, with the same commands.
const commands = Object.entries(rustSources)
  .filter(([path]) => !path.endsWith("/tray_mobile.rs"))
  .flatMap(([, source]) => parseCommands(source));
const names = (list: string[]) => [...new Set(list)].sort();
/** What is in `a` and not in `b`. */
const missing = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));

describe("the commands", () => {
  it("are found in the Rust source, none twice", () => {
    expect(commands.length).toBeGreaterThan(150);
    expect(names(commands.map((c) => c.name))).toHaveLength(commands.length);
  });

  it("are all registered, and every registered one is a command", () => {
    const registered = parseHandlers(libRs);
    expect(missing(commands.map((c) => c.name), registered), "#[tauri::command] but not in generate_handler!").toEqual([]);
    expect(missing(registered, commands.map((c) => c.name)), "in generate_handler! but no #[tauri::command]").toEqual([]);
  });

  it("are all invoked by the frontend, and it invokes nothing else", () => {
    const invoked = names(Object.values(frontend).flatMap(parseInvoked));
    expect(invoked.length).toBeGreaterThan(150);
    expect(missing(commands.map((c) => c.name), invoked), "a command nothing calls").toEqual([]);
    expect(missing(invoked, commands.map((c) => c.name)), "a call to a command that does not exist").toEqual([]);
  });

  it("take their arguments by the names the frontend uses", () => {
    const table = commandTable();
    expect(table.send_message.params.map((p) => p.name)).toEqual(
      expect.arrayContaining(["roomId", "body", "replyTo", "threadId"]),
    );
    expect(table.send_message.params.find((p) => p.name === "replyTo")?.optional).toBe(true);
    expect(table.send_message.params.find((p) => p.name === "roomId")?.optional).toBe(false);
    // State and AppHandle are the backend's own, never sent.
    expect(table.start_sync.params).toEqual([]);
    expect(table.send_file_bytes.raw).toBe(true);
    expect(table.set_own_avatar.raw).toBe(true);
  });
});

describe("the parser", () => {
  const sample = `
    /// Doc with a comma, and (a bracket.
    #[tauri::command]
    pub async fn send_it(
        app: AppHandle,
        state: State<'_, Map<String, Vec<u8>>>,
        room_id: String, // trailing, comment
        reply_to: Option<String>,
        pairs: Vec<(String, u32)>,
    ) -> CmdResult<()> { Ok(()) }

    #[tauri::command]
    #[cfg(feature = "e2e")]
    pub fn test_only(x: String) {}

    #[cfg(feature = "e2e")]
    #[tauri::command]
    pub fn test_only_too(x: String) {}

    #[tauri::command]
    fn take_bytes(auth: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> CmdResult<String> {
        let s = r"\\?\"; let c = '"'; let t = "(,";
        Ok(s.into())
    }
  `;

  it("reads arguments, skips what Tauri fills in, and leaves out the e2e feature", () => {
    expect(parseCommands(sample)).toEqual([
      {
        name: "send_it",
        raw: false,
        ret: null,
        params: [
          { name: "roomId", optional: false },
          { name: "replyTo", optional: true },
          { name: "pairs", optional: false },
        ],
      },
      { name: "take_bytes", raw: true, ret: "String", params: [] },
    ]);
  });

  it("leaves out handlers behind the e2e feature", () => {
    const lib = `.invoke_handler(tauri::generate_handler![
      a::one, // comment, with a comma
      #[cfg(feature = "e2e")]
      e2e::two,
      b::three,
    ])`;
    expect(parseHandlers(lib)).toEqual(["one", "three"]);
  });

  it("reads invoke calls with and without a type", () => {
    const ts = `invoke("one"); invoke<Map<string, X[]>>("two", { a }); invoke<void>(  "three_x", bytes, o)`;
    expect(parseInvoked(ts)).toEqual(["one", "two", "three_x"]);
  });

  it("reports a renamed argument, a command that went missing, and one that was never registered", () => {
    const real = Object.entries(rustSources).find(([, text]) => text.includes("pub async fn knock_requests("))![1];
    const renamed = real.replace(/(pub async fn knock_requests\([^)]*?)room_id: String/, "$1chat_id: String");
    expect(renamed).not.toBe(real);
    const table = toTable(parseCommands(renamed));
    expect(check(table, "knock_requests", { roomId: "!a:b" })).toEqual([
      'knock_requests has no argument "roomId"',
      'knock_requests needs "chatId"',
    ]);

    const gone = real.replace("#[tauri::command]\npub async fn knock_requests(", "pub async fn knock_requests(");
    expect(gone).not.toBe(real);
    expect(parseCommands(gone).map((c) => c.name)).not.toContain("knock_requests");

    const unregistered = libRs.replace("knocking::knock_requests,", "");
    expect(unregistered).not.toBe(libRs);
    expect(missing(commands.map((c) => c.name), parseHandlers(unregistered))).toEqual(["knock_requests"]);
  });

  it("checks one call as the real command would see it", () => {
    const table = commandTable();
    expect(check(table, "send_message", { roomId: "!a:b", body: "hi", replyTo: null })).toEqual([]);
    expect(check(table, "send_message", { roomId: "!a:b", body: "hi", replyTo: undefined, extra: undefined })).toEqual([]);
    expect(check(table, "send_message", { roomId: "!a:b", body: "hi", extra: 1 })).toEqual([
      'send_message has no argument "extra"',
    ]);
    expect(check(table, "send_message", { roomId: "!a:b" })).toEqual(['send_message needs "body"']);
    expect(check(table, "send_message", { roomId: null, body: "x" })).toEqual(['send_message needs "roomId", not null']);
    expect(check(table, "no_such_command", {})).toEqual(["no_such_command is not a command of the Rust side"]);
    expect(check(table, "send_file_bytes", new Uint8Array(1))).toEqual([]);
    expect(check(table, "send_file_bytes", { roomId: "x" })).toEqual(["send_file_bytes takes raw bytes as its body"]);
  });
});

describe("the fake backend", () => {
  it("refuses a command that does not exist, an unknown argument and a missing one", async () => {
    backend({ knock_requests: { requests: [], can_answer: false } });
    await expect(invoke("knock_requests", { roomId: "!a:b" })).resolves.toBeDefined();
    await expect(invoke("no_such_command", {})).rejects.toThrow(/not a command/);
    await expect(invoke("knock_requests", { room: "!a:b" })).rejects.toThrow(/no argument "room"/);
    await expect(invoke("knock_requests", {})).rejects.toThrow(/needs "roomId"/);
    expect(contractProblems()).toHaveLength(4); // the unknown argument also leaves "roomId" missing
    contractProblems().length = 0; // expected here: the afterEach check would fail the test
  });

  it("refuses to be given an answer for a command that does not exist", () => {
    expect(() => backend({ no_such_command: 1 })).toThrow(/not a command of the Rust side/);
  });

  it("keeps the headers of a raw body, decoded", async () => {
    backend({ send_file_bytes: undefined });
    await invoke("send_file_bytes", new Uint8Array([1]) as never, { headers: { "x-room-id": "%21a%3Ab", "x-mime": "image%2Fpng" } });
    expect(callHeaders("send_file_bytes")).toEqual([{ "x-room-id": "!a:b", "x-mime": "image/png" }]);
    expect(callsTo("send_file_bytes")).toHaveLength(1);
  });
});
