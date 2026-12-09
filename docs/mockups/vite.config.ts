// Dev server for the README screenshots: serves the real UI with a fake backend.
import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  plugins: [solid()],
  resolve: { conditions: ["browser", "development"] },
  server: { port: 1430, strictPort: true },
});
