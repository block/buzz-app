import react from "@vitejs/plugin-react";
import { linguiPlugin } from "../lingui-plugin.mjs";
import { fileURLToPath } from "node:url";

// Deliberately independent of vite.config.ts: no live broker, env file or identity.
// The gallery imports production components whose Lingui macros need the same
// transform the app build applies, or their modules fail at evaluation.
export default {
  root: fileURLToPath(new URL("../../", import.meta.url)),
  envFile: false,
  plugins: [react(), linguiPlugin()],
  server: { host: "127.0.0.1", port: 1444, strictPort: true },
};
