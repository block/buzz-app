import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { linguiPlugin } from "./tests/lingui-plugin.mjs";

// Product specimens have their own document, CSS reset and bundle. The design
// viewer's core-only import guard remains unchanged.
export default defineConfig({
  plugins: [react(), linguiPlugin({ keepSource: true })],
  resolve: {
    alias: {
      // Specimens render shared controls that call useLingui/t; point the
      // macro-generated import at the boundary-safe fixture stub so the
      // gallery shows source-language labels without the app's .po catalogs.
      "#localization": fileURLToPath(
        new URL(
          "./tests/fixtures/design-system/localization-stub.ts",
          import.meta.url,
        ),
      ),
    },
  },
  // Keep simultaneous specimen and desktop servers from invalidating each other.
  cacheDir: "node_modules/.vite-message-gallery",
  publicDir: false,
  base: "./",
  build: {
    outDir: "dist/design-system",
    emptyOutDir: false,
    rollupOptions: { input: "tests/fixtures/message-gallery.html" },
  },
});
