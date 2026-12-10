import { test, expect } from "./fixture.mjs";
import {
  openPage,
  openSettings,
  closeSettings,
  selectSettingsSection,
  settingsSections,
  chooseColorMode,
  settlePanelMotion,
} from "./navigation.mjs";
import { pluginAction } from "./plugin-settings.mjs";
import { openChannelDetails } from "./channel-details.mjs";

test.use({
  pluginFixtures: true,
  enabledPlugins: ["example.conversation-sounds"],
  dmLabels: true,
  dmMembers: { "dm-peer": [0] },
  channelNames: { alpha: "Project updates", beta: "General" },
  historyCounts: { alpha: 0, beta: 0 },
  video: "on",
});
// Real channel and DM details hosts, shared Select keyboard/focus, persistence
// and the real sound asset path. Only OS and WebAudio device boundaries are replaced.
test("external conversation sounds in channel and DM details, persistence and fallback", async ({
  page,
  app,
}, info) => {
  await page.addInitScript(() => {
    window.notices = [];
    window.audioStarts = 0;
    window.Notification = class {
      static permission = "granted";
      static async requestPermission() {
        return "granted";
      }
      constructor(title, options) {
        window.notices.push({ title, options });
      }
      close() {}
    };
    window.AudioContext = class {
      destination = {};
      async resume() {}
      async close() {}
      async decodeAudioData() {
        return {};
      }
      createBufferSource() {
        return {
          connect() {},
          disconnect() {},
          stop() {},
          start() {
            window.audioStarts++;
          },
        };
      }
    };
  });
  const choose = async (label, name) => {
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
    // Select retains a closed popup in the DOM; await dismissal, not removal.
    await expect(
      page.getByRole("listbox", { includeHidden: true }).filter({
        has: page.getByRole("option", {
          name,
          exact: true,
          includeHidden: true,
        }),
      }),
    ).toBeHidden();
  };
  const panel = page.getByRole("complementary", {
    name: "Channel settings",
    exact: true,
  });
  const details = async (id) => {
    if (await panel.isVisible())
      await page
        .getByRole("button", {
          name: "Close Channel settings tab",
          exact: true,
        })
        .click();
    await page.locator(`button[data-channel-id="${id}"]`).click();
    await openChannelDetails(page);
    await expect(panel).toBeVisible();
  };
  const notify = async (key) => {
    expect(
      await page.evaluate((sourceKey) => {
        const owner = window.fixtureRelay.snapshot();
        return window.fixtureNotify({
          sourceKey,
          target: {
            version: 1,
            kind: "conversation",
            scope: { viewer: owner.viewer, communityOrigin: owner.origin },
            channelId: "dm-peer",
          },
          title: "Sample notification",
        });
      }, key),
    ).toBe(true);
  };
  await page.goto(app.origin);
  await openPage(page, "Messages");
  await details("alpha");
  await expect(
    panel.getByRole("button", { name: "View members", exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("combobox", { name: "Custom channel sound", exact: true }),
  ).toHaveText("Use default");
  await choose("Custom channel sound", "ping");
  await expect.poll(() => page.evaluate(() => window.audioStarts)).toBe(1);
  await settlePanelMotion(page);
  await page.screenshot({ path: info.outputPath("CHANNEL_DETAILS_SOUND.png") });
  await details("dm-peer");
  await choose("Notification sound", "bong");
  await expect.poll(() => page.evaluate(() => window.audioStarts)).toBe(2);
  await settlePanelMotion(page);
  await page.screenshot({ path: info.outputPath("DM_DETAILS_SOUND.png") });
  const soundRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/sounds/"))
      soundRequests.push(new URL(request.url()).pathname);
  });
  await notify("selected");
  await expect.poll(() => page.evaluate(() => window.notices.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.audioStarts)).toBe(3);
  expect(soundRequests).toEqual(["/sounds/bong.mp3"]);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Channel actions", exact: true }),
  ).toBeVisible();
  await openChannelDetails(page);
  await expect(
    panel.getByRole("combobox", { name: "Notification sound", exact: true }),
  ).toHaveText("bong");
  await details("alpha");
  await expect(
    panel.getByRole("combobox", { name: "Custom channel sound", exact: true }),
  ).toHaveText("ping");
  await openSettings(page);
  await expect(
    settingsSections(page).getByRole("button", {
      name: "Conversation sounds",
      exact: true,
    }),
  ).toHaveCount(0);
  await selectSettingsSection(page, "Appearance");
  await chooseColorMode(page, "Dark");
  await closeSettings(page);
  await details("dm-peer");
  await page.setViewportSize({ width: 480, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "125%";
  });
  const sound = panel.getByRole("combobox", {
    name: "Notification sound",
    exact: true,
  });
  await expect(sound).toHaveText("bong");
  await sound.scrollIntoViewIfNeeded();
  await sound.focus();
  await settlePanelMotion(page);
  await page.screenshot({
    path: info.outputPath("DM_DETAILS_DARK_NARROW_LARGE_TEXT.png"),
  });
  await sound.press("Space");
  await expect(
    page.getByRole("option", { name: "bong", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Home");
  await expect(
    page.getByRole("option", { name: "Use default", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sound).toHaveText("Use default");
  await expect(sound).toBeFocused();
  // Leave a real override selected so disabling, not reset, must restore defaults.
  await choose("Notification sound", "bong");
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await openSettings(page);
  await selectSettingsSection(page, "Manage plugins");
  await pluginAction(page, "Conversation sounds").click();
  await expect(pluginAction(page, "Conversation sounds")).toHaveAccessibleName(
    "Enable Conversation sounds",
  );
  await closeSettings(page);
  await expect(
    panel.getByRole("combobox", { name: "Notification sound", exact: true }),
  ).toHaveCount(0);
  soundRequests.length = 0;
  await notify("disabled");
  await expect.poll(() => page.evaluate(() => window.notices.length)).toBe(1);
  await expect.poll(() => soundRequests).toEqual(["/sounds/flutter.mp3"]);
});
