// Dev server for the browser tests: the real app, in a dev build so Solid prints its diagnostics.
import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  plugins: [solid()],
  resolve: { conditions: ["browser", "development"] },
  server: { port: Number(process.env.E2E_PORT ?? 1431), strictPort: true },
});
