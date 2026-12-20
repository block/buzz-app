import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// Vite 8 bundles this file into its config with Rolldown, which resolves the
// plugin's import graph ahead of time and cannot load its native `.node`
// binding. Load the plugin at runtime instead: the specifier is built
// dynamically so no bundler rewrites it into a static import.
const require = createRequire(import.meta.url);
const { lingui } = require(["@lingui", "vite-plugin"].join("/"));

/** Host source uses Lingui macros and imports `.po` catalogs; fixture servers
 * that skip `vite.config.ts` need the same transform. */
export const linguiPlugin = () =>
  lingui({
    macroTransform: true,
    configPath: fileURLToPath(new URL("../lingui.config.ts", import.meta.url)),
  });
