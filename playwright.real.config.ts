import { defineConfig } from "@playwright/test";

// Tests of the real app: the built Hearth with the e2e feature, against a real Synapse. On Windows
// the window is attached to over CDP (WebView2), on Linux driven through WebKitWebDriver
// (e2e-real/webdriver.ts). `pnpm e2e:real` builds and runs them, `pnpm e2e:real:linux` does so in Docker.
export default defineConfig({
  testDir: "e2e-real",
  // A slow start (E2E_ATTACH_TIMEOUT) must fit in the test's time.
  timeout: 120_000 + Math.max(0, Number(process.env.E2E_ATTACH_TIMEOUT) || 0) * 1000,
  expect: { timeout: 20_000 },
  workers: 1,
  fullyParallel: false,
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
