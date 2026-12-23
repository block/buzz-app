import { finalizeEvent, generateSecretKey } from "nostr-tools";
import { test, expect } from "./fixture.mjs";
import { communitySwitcher } from "./navigation.mjs";
import { open } from "./timeline.mjs";

// Both fixture communities hold an Alpha with the same channel ID, so only the
// community a link names tells them apart.
test.use({
  historyCounts: { alpha: 3, beta: 0 },
  video: "on",
});

/** A message from someone else, in `community`'s history before it opens. */
function seededMessage(
  app,
  community,
  content,
  { channel = "alpha", root } = {},
) {
  const history = app.histories.get(`${community}/${channel}`);
  const event = finalizeEvent(
    {
      kind: 9,
      content,
      created_at: (history.at(-1)?.created_at ?? 1_700_000_000) + 1,
      tags: [["h", channel], ...(root ? [["e", root, "", "reply"]] : [])],
    },
    generateSecretKey(),
  );
  history.push(event);
  return event;
}

/** The exact reads of messages `ids` in `community`, as they happen. */
async function readsOf(page, community, ...ids) {
  const reads = [];
  await page.route(`**/api/relay/${community}/query`, async (route) => {
    const filters = route.request().postDataJSON() ?? [];
    for (const id of ids)
      if (filters.some((filter) => filter.ids?.includes(id))) reads.push(id);
    await route.fallback();
  });
  return reads;
}

const linkRow = (page, id) =>
  page.locator(`[data-channel-timeline] [data-message-id="${id}"]`);
const secondary = encodeURIComponent("https://secondary.example");

/** The desktop shell's link queue, with links taken at launch. */
async function nativeLinks(page, links = []) {
  await page.addInitScript((links) => {
    window.isTauri = true;
    let next = 0;
    const callbacks = new Map();
    window.__TAURI_INTERNALS__ = {
      transformCallback(callback, once = false) {
        const id = ++next;
        callbacks.set(id, (value) => {
          if (once) callbacks.delete(id);
          callback?.(value);
        });
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      invoke: async (command, args) => {
        if (command === "deep_link_take") return links.splice(0);
        if (command === "deep_link_watch") {
          let index = 0;
          window.deliverLink = (url) => {
            links.push(url);
            callbacks.get(args.onEvent.id)({
              index: index++,
              message: { pending: links.length },
            });
          };
          return;
        }
        if (command === "plugin_catalog")
          return {
            status: "ready",
            externalPluginsPaused: false,
            catalog: {
              profile: "fixture",
              location: "isolated IPC",
              plugins: ["channels", "inbox"].map((name) => ({
                manifest: { id: `buzz.${name}`, name, apiVersion: 1 },
                source: "bundled",
                enabled: true,
                revision: "bundled",
                previous: null,
                reloadable: false,
                error: null,
              })),
            },
          };
        if (command === "app_agent_state_load") return {};
        if (command === "app_agent_state_set") return;
        if (command === "credential_pairing_communities") return;
        throw new Error(`Unexpected command ${command}`);
      },
    };
  }, links);
}

test("a desktop link that names a joined community opens its thread there, at launch and while running", async ({
  page,
  app,
}) => {
  const root = seededMessage(app, "secondary", "Secondary thread root");
  const cold = seededMessage(app, "secondary", "Launched into Secondary");
  const warm = seededMessage(app, "secondary", "Delivered while running", {
    root: root.id,
  });
  const primaryReads = await readsOf(page, "primary", cold.id, warm.id);
  await nativeLinks(page, [
    `buzz://message?channel=alpha&id=${cold.id}&relay=${secondary}`,
  ]);
  await page.goto(app.origin);
  await expect(communitySwitcher(page, "Secondary")).toBeVisible();
  await expect(page.getByText("Launched into Secondary").first()).toBeVisible();
  await page.evaluate(
    (url) => window.deliverLink(url),
    `buzz://message?channel=alpha&id=${warm.id}&thread=${root.id}&relay=${secondary}`,
  );
  const thread = page.getByRole("complementary", { name: "Thread" });
  await expect(thread.getByText("Delivered while running")).toBeVisible();
  await expect(communitySwitcher(page, "Secondary")).toBeVisible();
  expect(primaryReads).toEqual([]);
});

test("a desktop link that names a community the reader hasn't joined opens nothing", async ({
  page,
  app,
}) => {
  const target = seededMessage(app, "secondary", "Not for an unknown relay");
  const reads = await readsOf(page, "primary", target.id);
  const secondaryReads = await readsOf(page, "secondary", target.id);
  await nativeLinks(page);
  await open(page, app);
  await page.evaluate(
    (url) => window.deliverLink(url),
    `buzz://message?channel=alpha&id=${target.id}&relay=${encodeURIComponent("https://elsewhere.example")}`,
  );
  await expect(page.getByText("This link doesn’t work")).toBeVisible();
  await expect(communitySwitcher(page, "Primary")).toBeVisible();
  expect(reads).toEqual([]);
  expect(secondaryReads).toEqual([]);
});

test("a link without a community opens in the one the reader is in", async ({
  page,
  app,
}) => {
  const target = seededMessage(app, "secondary", "Only Secondary has it");
  const secondaryReads = await readsOf(page, "secondary", target.id);
  await nativeLinks(page);
  await open(page, app);
  await page.evaluate(
    (url) => window.deliverLink(url),
    `buzz://message?channel=alpha&id=${target.id}`,
  );
  await expect(
    page.getByText("This message isn’t available").first(),
  ).toBeVisible();
  await expect(communitySwitcher(page, "Primary")).toBeVisible();
  expect(secondaryReads).toEqual([]);
});

test("an HTTPS link to another joined community's message opens it there", async ({
  page,
  app,
}) => {
  const target = seededMessage(app, "secondary", "Linked by its address");
  await open(page, app);
  const message = app.append(
    "primary",
    "alpha",
    `See https://secondary.example/open/message?channel=alpha&id=${target.id}`,
  );
  await linkRow(page, message.id).getByRole("link").first().click();
  await expect(communitySwitcher(page, "Secondary")).toBeVisible();
  await expect(page.getByText("Linked by its address").first()).toBeVisible();
});

test.describe("a pinned message", () => {
  test.use({ productionBroker: true, readState: true, threadUnread: true });

  test("its HTTPS link to another joined community opens there", async ({
    page,
    app,
  }) => {
    const target = seededMessage(app, "secondary", "Pinned toward Secondary");
    const pinned = seededMessage(
      app,
      "primary",
      `[Pinned destination](https://secondary.example/open/message?channel=alpha&id=${target.id})`,
    );
    await page.route("**/api/relay/primary/query", async (route) => {
      const filters = route.request().postDataJSON();
      if (!filters.every((filter) => filter.kinds?.includes(30623)))
        return route.fallback();
      return route.fulfill({
        json: [
          app.signRelay({
            kind: 30623,
            content: "",
            tags: [
              ["d", "alpha"],
              ["h", "alpha"],
              ["e", pinned.id],
            ],
            created_at: Math.floor(Date.now() / 1000),
          }),
        ],
      });
    });
    await open(page, app);
    await page
      .getByRole("button", { name: "Channel actions", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "View pinned messages", exact: true })
      .click();
    await page
      .getByRole("list", { name: "Pinned messages" })
      .getByRole("link", { name: "Pinned destination", exact: true })
      .click();
    await expect(communitySwitcher(page, "Secondary")).toBeVisible();
    await expect(
      page.getByText("Pinned toward Secondary").first(),
    ).toBeVisible();
  });
});
