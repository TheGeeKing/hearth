import { defineConfig } from "@playwright/test";

// Browser tests drive the real UI against a fake backend (e2e/fake-tauri.js).
// Set E2E_PORT to run them in several worktrees at once: a server already on
// the port is reused, and would otherwise serve another worktree's code.
const url = `http://localhost:${process.env.E2E_PORT ?? 1431}`;

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.ts",
  timeout: 20_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: url,
    viewport: { width: 1280, height: 800 },
    // Set E2E_CHROME to use an installed Chromium or Chrome instead of Playwright's own download.
    launchOptions: process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : {},
  },
  webServer: {
    command: "pnpm exec vite --config e2e/vite.config.ts",
    url,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
