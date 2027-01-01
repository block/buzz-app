import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { linguiPlugin } from "./tests/lingui-plugin.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    // Shared controls call useLingui/t through the Lingui macro; the transform
    // must run here or the macro shim throws in the viewer at runtime.
    linguiPlugin({ keepSource: true }),
    {
      name: "design-system-boundary",
      generateBundle() {
        const allowed = [
          `${root}src/shared/design-system/`,
          `${root}tests/fixtures/design-system/`,
          `${root}tests/fixtures/design-system.html`,
          // The shared Bestie icon owns this one public artwork asset.
          `${root}public/bestie.png`,
        ];
        const forbidden = [...this.getModuleIds()].filter(
          (id) =>
            id.startsWith(root) &&
            !id.includes("/node_modules/") &&
            !allowed.some((prefix) => id.startsWith(prefix)),
        );
        if (forbidden.length)
          this.error(
            `Viewer imported non-design source:\n${forbidden.join("\n")}`,
          );
      },
    },
  ],
  publicDir: false,
  base: "./",
  resolve: {
    alias: {
      // Point the macro-generated localization import at the boundary-safe
      // fixture stub instead of the host service (which pulls in the .po
      // catalogs and app graph the viewer must not bundle).
      "#localization": fileURLToPath(
        new URL(
          "./tests/fixtures/design-system/localization-stub.ts",
          import.meta.url,
        ),
      ),
    },
  },
  server: {
    port: 1442,
    strictPort: true,
    open: "/tests/fixtures/design-system.html",
  },
  preview: { port: 1443, strictPort: true },
  build: {
    outDir: "dist/design-system",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: [
        "tests/fixtures/design-system.html",
        "tests/fixtures/design-system/thinking-avatar.html",
      ],
    },
  },
});
