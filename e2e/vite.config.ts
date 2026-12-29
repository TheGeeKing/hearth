// The browser tests' build: the real app in Solid's development build, which prints its diagnostics.
// Bundled and served as files: from a dev server, every page of every test loaded some 400 modules.
import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import { fileURLToPath } from "node:url";

const port = Number(process.env.E2E_PORT ?? 1431);

export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  mode: "development",
  plugins: [solid()],
  resolve: { conditions: ["browser", "development"] },
  // A folder per port, for runs side by side in one checkout.
  build: { outDir: `node_modules/.e2e/${port}`, emptyOutDir: true, minify: false, chunkSizeWarningLimit: 4000 },
  preview: { port, strictPort: true },
});
