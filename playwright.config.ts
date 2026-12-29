import { defineConfig } from "@playwright/test";

// Browser tests drive the real UI against a fake backend (e2e/fake-tauri.js).
// Set E2E_PORT to run them in several worktrees at once.
const url = `http://localhost:${process.env.E2E_PORT ?? 1431}`;

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.ts",
  timeout: 20_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  // Playwright takes half the cores: a CI runner has nothing else to do with the others.
  workers: process.env.CI ? "100%" : undefined,
  reporter: [["list"]],
  use: {
    baseURL: url,
    viewport: { width: 1280, height: 800 },
    // Set E2E_CHROME to use an installed Chromium or Chrome instead of Playwright's own download.
    launchOptions: process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : {},
  },
  webServer: {
    // NODE_ENV: `vite build` is a production build without it, whatever the mode.
    command: "pnpm exec vite build --config e2e/vite.config.ts --mode development && pnpm exec vite preview --config e2e/vite.config.ts",
    env: { NODE_ENV: "development" },
    url,
    // A server left on the port would serve an old build, or another worktree's.
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
