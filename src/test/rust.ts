// The Rust side as text, for the fake backend and the contract tests.
// Vite-only (`import.meta.glob`): Playwright's fixtures read the same files with `node:fs`.
import { parseCommands, toTable, type Table } from "./contract";

/** Every Rust source file of the app by path, except the module only the end-to-end build has. */
export const rustSources = import.meta.glob(["../../src-tauri/src/**/*.rs", "!../../src-tauri/src/e2e.rs"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

// Kept on globalThis, like the handlers: a test that resets modules still shares one table.
const g = globalThis as unknown as { __hearthCommands?: Table };

/** The commands the Rust side has and the arguments each takes. Parsed once per test file. */
export const commandTable = (): Table => (g.__hearthCommands ??= toTable(
    // tray_mobile.rs stands in for tray.rs on phones, with the same commands.
    Object.entries(rustSources)
      .filter(([path]) => !path.endsWith("/tray_mobile.rs"))
      .flatMap(([, source]) => parseCommands(source)),
  ));
