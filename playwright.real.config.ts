import { defineConfig } from "@playwright/test";

// Tests of the real app: the built Hearth with the e2e feature, against a real Synapse. On Windows
// the window is attached to over CDP (WebView2), on Linux driven through WebKitWebDriver
// (e2e-real/webdriver.ts). `pnpm e2e:real` builds and runs them, `pnpm e2e:real:linux` does so in Docker.
export default defineConfig({
  testDir: "e2e-real",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  // Every test has its own app, files, account and proxy: they only share the homeserver. More with
  // `--workers`. Real key presses go to the window in front, so those tests run alone.
  workers: process.env.HEARTH_E2E_OS_INPUT === "1" ? 1 : process.env.CI ? 2 : 4,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  outputDir: "test-results/e2e-real",
  use: { trace: "retain-on-failure" },
  // If an instance can reach the installed Hearth's files, nothing else should run.
  projects: [
    { name: "isolation", testMatch: "isolation.spec.ts" },
    { name: "real", testIgnore: "isolation.spec.ts", dependencies: ["isolation"] },
  ],
});
