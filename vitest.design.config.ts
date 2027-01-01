import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { linguiPlugin } from "./tests/lingui-plugin.mjs";

export default defineConfig({
  plugins: [linguiPlugin()],
  resolve: {
    alias: {
      // Design-system specimens call useLingui/t through the Lingui macro;
      // resolve it to the fixture stub (source language) instead of the host
      // service, keeping these tests off the app's .po catalogs.
      "#localization": fileURLToPath(
        new URL(
          "./tests/fixtures/design-system/localization-stub.ts",
          import.meta.url,
        ),
      ),
    },
  },
  test: {
    include: [
      "src/shared/design-system/**/*.test.{ts,tsx}",
      "tests/fixtures/design-system/**/*.test.ts",
    ],
  },
});
