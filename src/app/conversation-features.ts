import type { BundledPlugin } from "../plugins/manager";
import emojiManifest from "../bundled/emoji/manifest.json";
import * as emoji from "../bundled/emoji";
import mentionsManifest from "../bundled/mentions/manifest.json";
import * as mentions from "../bundled/mentions";
import scheduledManifest from "../bundled/scheduled/manifest.json";
import * as scheduled from "../bundled/scheduled";
import { PLUGIN_REQUEST_REVIEWER } from "../plugins/review-access";
import * as pluginRequests from "./plugin-request-feature";

// Host-owned features use the shared contribution lifecycle, without catalog
// entries or saved enablement. Keep their keys for composer and huddle consumers.
export const conversationFeatures: readonly BundledPlugin[] = [
  { manifest: { ...emojiManifest, apiVersion: 1 }, module: emoji },
  { manifest: { ...mentionsManifest, apiVersion: 1 }, module: mentions },
  // Shown in the sidebar only while messages are scheduled; never a pin.
  { manifest: { ...scheduledManifest, apiVersion: 1 }, module: scheduled },
  {
    manifest: {
      id: PLUGIN_REQUEST_REVIEWER,
      name: "Plugin requests",
      apiVersion: 1,
      description: "Review agents' plugin requests in their conversations.",
    },
    module: pluginRequests,
  },
];
