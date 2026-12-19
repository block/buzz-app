// RU manual entry: opens the isolated loopback fixture in the Russian locale,
// proves the community and thread composers are ready, then holds for the
// Playwright Inspector. The whole spec SKIPS unless BUZZ_RU_MANUAL_ENTRY=1.
// The fixture pre-joins the primary "Alpha" community against the loopback
// broker (real membership, ephemeral keys) — no join happens here; hosted
// create/join journeys stay in hosted-create-join.spec.mjs. Loopback-only:
// no real external services, credentials, or production state. No auto-send,
// no sleeps.
import { test, expect } from "./fixture.mjs";

test.use({
  // Built-in Playwright context option: the app resolves its locale from the
  // navigator, so the RU catalog applies exactly as in localization.spec.
  locale: "ru-RU",
  // Seed #Alpha with thread roots (thread-composer-focus pattern).
  productionBroker: true,
  readState: true,
  threadUnread: true,
  historyCounts: { alpha: 20, beta: 1 },
});

test.skip(
  process.env.BUZZ_RU_MANUAL_ENTRY !== "1",
  'manual RU entry: run with $env:BUZZ_RU_MANUAL_ENTRY = "1" and --debug',
);

test("RU manual entry holds both composers for the Inspector", async ({
  page,
  app,
}) => {
  // Proven RU readiness (localization.spec pattern): the community button is
  // user content ("Alpha"), the composer chrome is RU, the field keeps the
  // document's English metadata. No EN-named helpers here.
  await page.goto(app.origin);
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const composer = page.getByRole("textbox", {
    name: "Сообщение в #Alpha",
    exact: true,
  });
  await expect(composer).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Отправить сообщение", exact: true }),
  ).toBeVisible();

  // Visible RU channel placeholder overlay: CSS-drawn from data-lead
  // (contextual catalog "Message" -> RU "Сообщение в") + the channel icon +
  // data-name; the #Alpha composer renders it while the input is empty.
  await expect(
    page.locator(
      'span[aria-hidden="true"][data-lead="Сообщение в"][data-name="Alpha"]',
    ),
  ).toBeVisible();

  // Thread composer: open the first seeded "Thread root" in #Alpha. The
  // trigger's a11y label is the RU thread-summary plural ("Ветка: N
  // ответ/ответа/ответов") from the restored catalog msgstr, so the
  // locator asserts the localized form.
  const roots = app.histories
    .get("primary/alpha")
    .filter((row) => row.content.startsWith("Thread root"));
  expect(roots.length).toBeGreaterThan(0);
  const trigger = page
    .locator(`[data-channel-timeline] [data-message-id="${roots[0].id}"]`)
    .getByRole("button", { name: /^Ветка: \d+ (ответ|ответа|ответов)/ });
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(
    page.getByRole("textbox", { name: "Ответить в ветке", exact: true }),
  ).toBeVisible();

  // Single hold at readiness: the spec only runs with the env gate, and the
  // run command uses --debug (headed + Inspector) so the pause opens it.
  await page.pause();
});
