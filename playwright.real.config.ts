import { defineConfig } from "@playwright/test";

// Tests of the real app (Windows only): the built Hearth with the e2e feature,
// attached to over CDP, against a real Synapse. `pnpm e2e:real` builds and runs them.
export default defineConfig({
  testDir: "e2e-real",
  timeout: 120_000,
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
