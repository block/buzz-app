import { defineConfig } from "vite";
import { linguiPlugin } from "./tests/lingui-plugin.mjs";

// Builds the standalone Buzz MCP server: one Node script with its dependencies
// bundled, run as `node dist-buzz-mcp/buzz-mcp.mjs`.
export default defineConfig({
  publicDir: false,
  // Tool titles resolve through the localization service, which uses Lingui
  // macros and imports the `.po` catalogs; the transform must run here too.
  plugins: [linguiPlugin()],
  ssr: { noExternal: true, target: "node" },
  build: {
    outDir: "dist-buzz-mcp",
    emptyOutDir: true,
    ssr: "src/buzz-mcp/main.ts",
    rolldownOptions: {
      output: { entryFileNames: "buzz-mcp.mjs", codeSplitting: false },
    },
  },
});
