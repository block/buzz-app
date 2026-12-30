import { finalizeEvent, generateSecretKey } from "nostr-tools";
import { hoverMessage } from "../message-actions.mjs";
import { test, expect, repeats, timeline } from "./runner.mjs";
import { populateThread, THREAD_CHANNEL } from "./thread-corpus.mjs";

// Moving the inline thread to its side-panel tab, with the app's own motion
// and every read taking 200ms.
const REPLIES = 120;
const history = '[aria-label="Thread messages"]';
const side = `[data-panel-workspace] ${history}`;

test.use({
  productionBroker: true,
  readState: true,
  threadPlacement: "inline",
  relayLatencyMs: 200,
  inboxThreadWindow: true,
  channelIds: ["alpha", THREAD_CHANNEL],
  historyCounts: { alpha: 40, [THREAD_CHANNEL]: 0 },
});

for (let i = 1; i <= repeats; i++)
  test(`thread-move-side sample ${i}`, async ({ page, app, perf }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const root = populateThread(app, { replies: REPLIES });
    const channel = app.histories.get(`primary/${THREAD_CHANNEL}`);
    for (let n = 0; n < 40; n++)
      channel.push(
        finalizeEvent(
          {
            kind: 9,
            created_at: root.created_at - 100 + n,
            content: `**Channel** message ${n} with \`code\` and a [link](https://example.org/${n})`,
            tags: [["h", THREAD_CHANNEL]],
          },
          generateSecretKey(),
        ),
      );
    await perf.setup(THREAD_CHANNEL);
    await hoverMessage(
      page.locator(
        `${timeline(THREAD_CHANNEL)} [data-message-id="${root.id}"]`,
      ),
    );
    await page
      .locator('[role="group"][aria-label="Message actions"]:popover-open')
      .getByRole("button", { name: "Reply", exact: true })
      .click();
    const sheet = page.locator("[data-details-sheet-surface]");
    const inline = sheet.locator(history);
    await expect(inline.locator("[data-message-id]").first()).toBeVisible();
    await expect(inline).not.toHaveAttribute("data-positioning");
    await expect(inline).toHaveAttribute("aria-busy", "false");
    await perf.settle(THREAD_CHANNEL);
    const shown = (scope) =>
      page.locator(scope).evaluate((element) => {
        const box = element.getBoundingClientRect();
        const rows = [...element.querySelectorAll("[data-message-id]")];
        return {
          mounted: rows.length,
          top: element.scrollTop,
          first: rows.find((r) => r.getBoundingClientRect().bottom > box.top)
            ?.dataset.messageId,
        };
      });
    const before = await shown(`[data-details-sheet-surface] ${history}`);
    await page.evaluate((selector) => {
      const mark = {};
      window.moveMark = mark;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          if (entry.name === "click") {
            mark.paintMs = entry.duration;
            mark.handlerMs = entry.processingEnd - entry.processingStart;
          }
      }).observe({ type: "event", durationThreshold: 16 });
      document.addEventListener(
        "click",
        (event) => {
          const start = event.timeStamp;
          const step = () => {
            const element = document.querySelector(selector);
            if (
              element?.querySelector("[data-message-id]") &&
              !element.hasAttribute("data-positioning")
            )
              mark.rowsMs = performance.now() - start;
            else requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        },
        { capture: true, once: true },
      );
    }, side);
    const sample = await perf.measure(THREAD_CHANNEL, {
      act: async () => {
        await sheet
          .getByRole("button", { name: "Move to side panel", exact: true })
          .click();
        await expect(page.locator(side)).not.toHaveAttribute(
          "data-positioning",
        );
        await expect(sheet).toHaveCount(0);
      },
      selector: side,
      ids: [root.id, ...app.inboxWindow.replies.map((event) => event.id)],
      timeoutMs: 30_000,
      work: { replies: REPLIES, before },
    });
    sample.work.after = await shown(side);
    Object.assign(sample.metrics, await page.evaluate(() => window.moveMark));
    await perf.save(sample);
  });
