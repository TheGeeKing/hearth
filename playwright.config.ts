import { defineConfig } from "@playwright/test";

// Browser tests drive the real UI against a fake backend (e2e/fake-tauri.js).
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.ts",
  timeout: 20_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:1431",
    viewport: { width: 1280, height: 800 },
    // Set E2E_CHROME to use an installed Chromium or Chrome instead of Playwright's own download.
    launchOptions: process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : {},
  },
  webServer: {
    command: "pnpm exec vite --config e2e/vite.config.ts",
    url: "http://localhost:1431",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
