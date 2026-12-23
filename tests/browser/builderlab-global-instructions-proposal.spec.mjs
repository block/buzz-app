import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test as base, expect } from "./fixture.mjs";
import { fakeBuilderlab } from "./builderlab-fake.mjs";
import { openSettings, selectSettingsSection } from "./navigation.mjs";

const test = base;
test.use({
  productionBroker: true,
  builderlabLogin: true,
  developmentReact: true,
  video: "on",
  historyCounts: { alpha: 0, beta: 0 },
  savedCommunities: ["primary"],
});

const folder = new URL("./local-agents-sync-plugin/", import.meta.url);
const LOCAL_AGENTS = "# Team rules\nPrefer small PRs.\nCite sources.\n";

// An installed (external) plugin through the desktop plugin bridge: only the
// bridge is faked, so the plugin runs under the real runtime with an issued
// owner whose manifest grants come from its own manifest.json.
async function installPlugin(page) {
  const manifest = JSON.parse(
    await readFile(new URL("manifest.json", folder), "utf8"),
  );
  const code = await readFile(new URL("plugin.js", folder), "utf8");
  await page.addInitScript(
    ({ manifest, code, local }) => {
      window.isTauri = true;
      const bundled = ["buzz.channels", "block.builderlab"].map((id) => ({
        manifest: {
          id,
          name: id === "block.builderlab" ? "Builderlab" : "Channels",
          apiVersion: 1,
        },
        source: "bundled",
        enabled: true,
        revision: "bundled",
        previous: null,
        reloadable: false,
        error: null,
      }));
      const plugins = [
        ...bundled,
        {
          manifest,
          source: "external",
          enabled: true,
          revision: "installed",
          previous: null,
          reloadable: true,
          updateSource: null,
          error: null,
        },
      ];
      let nextCallback = 0;
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => ++nextCallback,
        unregisterCallback() {},
        invoke: async (command, args) => {
          if (command === "plugin_catalog")
            return {
              status: "ready",
              externalPluginsPaused: false,
              catalog: {
                profile: "fixture",
                location: "isolated IPC",
                plugins: structuredClone(plugins),
              },
            };
          if (command === "plugin_module") return code;
          if (command === "plugin_host_read_file") {
            if (args.id !== manifest.id || args.path !== "~/AGENTS.md")
              throw new Error("No such file");
            return new TextEncoder().encode(window.localAgents ?? local).buffer;
          }
          if (command === "deep_link_take") return [];
          if (command === "deep_link_watch") return;
          if (command === "app_agent_state_load") return {};
          if (command === "app_agent_state_set") return;
          if (command === "credential_pairing_communities") return;
          throw new Error(`Unexpected command ${command}`);
        },
      };
    },
    { manifest, code, local: LOCAL_AGENTS },
  );
}

const openSyncCard = async (page) => {
  await openSettings(page);
  await selectSettingsSection(page, "AGENTS.md sync");
  return page.getByRole("region", { name: "AGENTS.md sync" });
};

test("an installed plugin proposes global instructions the user reviews and saves", async ({
  page,
  app,
}, info) => {
  const server = await fakeBuilderlab(page, "Initial remote instructions.");
  await installPlugin(page);
  const shots = [];
  const shot = async (name) => {
    const path = info.outputPath(name);
    await page.screenshot({ path });
    shots.push([name, path]);
  };
  await page.goto(app.origin);

  // 1. The plugin read both sides and found the drift.
  const card = await openSyncCard(page);
  await expect(
    card.getByText(/Drifted: local AGENTS.md out of sync/),
  ).toBeVisible();
  await expect(
    card.getByText(/Local [0-9a-f]{12} · Remote [0-9a-f]{12}/),
  ).toBeVisible();
  await shot("demo-step1-plugin-drifted.png");

  // 2. Review & Sync opens Instructions with the file's text as a draft.
  await card
    .getByRole("button", { name: "Review & Sync to Remote Agents" })
    .click();
  const box = page.getByRole("textbox", { name: "Global instructions" });
  await expect(box).toHaveValue(LOCAL_AGENTS);
  await expect(
    page.getByText(/Proposed by Local AGENTS.md Sync/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Discard", exact: true }),
  ).toBeVisible();
  // Nothing was written: the host leaves the decision to the user.
  expect(server.saves).toEqual([]);
  expect(server.instructions).toBe("Initial remote instructions.");
  await page
    .getByRole("button", { name: "Save", exact: true })
    .scrollIntoViewIfNeeded();
  await shot("demo-step2-settings-proposed.png");

  // 3. Save persists, and the plugin now reads the remote text back.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);
  expect(server.saves).toEqual([
    { settings: { global_instructions: LOCAL_AGENTS } },
  ]);
  await page.getByRole("button", { name: "Close Settings" }).click();
  const again = await openSyncCard(page);
  await expect(
    again.getByText(/In sync: local AGENTS.md matches/),
  ).toBeVisible();
  await shot("demo-step3-plugin-insync.png");

  // Keep the artifacts when asked: BUZZ_DEMO_DIR=/some/folder.
  const video = page.video();
  await page.close();
  const dir = process.env.BUZZ_DEMO_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    for (const [name, path] of shots) await copyFile(path, join(dir, name));
    if (video)
      await copyFile(await video.path(), join(dir, "demo-e2e-recording.webm"));
  }
});
