import { test, expect } from "./fixture.mjs";
import { anchor, expectAnchor, open, settle, wheel } from "./timeline.mjs";

// Browser-only: the order of a smooth scroll step, a row's resize and Virtua's
// list-height commit within one frame. The Mac WebKit wheel glide writes
// scrollTop in a frame callback, so a row that shrinks in that frame reaches
// the list before the step's scroll event does. Both engines report Mac WebKit
// here, as in wheel-smoothing.spec.mjs.
test.use({
  productionBroker: true,
  historyCounts: { alpha: 640, beta: 20 },
  historyRowsPerSecond: 30,
  reducedMotion: "no-preference",
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    Object.defineProperty(navigator, "vendor", {
      value: "Apple Computer, Inc.",
    });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 0 });
    // The glide reads wheels less than 200ms apart as one device's gesture.
    let last = -Infinity;
    addEventListener(
      "wheel",
      (event) => {
        last = Math.max(last, event.timeStamp);
      },
      { capture: true, passive: true },
    );
    window.__wheelGesture = () =>
      (last = Math.max(performance.now(), last + 200));
  });
});

const history = (page) =>
  page.getByRole("region", { name: "Channel message history" });
// One mouse wheel notch, about 124px.
const NOTCH = 6554 * 31 * (40 / 65536);
const BLOCK = 400;
// A step whose half is clearly past expectAnchor's 4px tolerance.
const STEP = 14;

// A pointer held over history holds the row the reader reads while an older
// page lands above it.
async function hold(page, app) {
  await open(page, app, { cold: true, hold: true });
  await history(page).hover();
  await wheel(page, -1400);
  expect(app.pending).toHaveLength(1);
  const pending = app.pending.shift();
  const box = await history(page).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const held = await anchor(page);
  const height = await history(page).evaluate((e) => e.scrollHeight);
  pending.release();
  await expect
    .poll(() => history(page).evaluate((e) => e.scrollHeight))
    .toBeGreaterThan(height);
  await settle(page);
  await expectAnchor(page, held);
}

async function toGap(page, gap) {
  for (let i = 0; i < 4; i++) {
    await history(page).evaluate(async (e, gap) => {
      const target = e.scrollHeight - e.clientHeight - gap;
      if (Math.abs(e.scrollTop - target) < 1) return;
      const scrolled = new Promise((resolve) => {
        e.addEventListener("scroll", resolve, { once: true });
        setTimeout(resolve, 500);
      });
      e.scrollTop = target;
      await scrolled;
    }, gap);
    await settle(page);
  }
}

// Bring the reader `gap` px from the end with a block of content in the
// newest row, which shrinks later.
async function nearEnd(page, gap) {
  await toGap(page, gap);
  await history(page).evaluate((e, height) => {
    const rows = [...e.querySelectorAll("[data-message-id]")].sort(
      (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
    );
    const block = document.createElement("div");
    block.dataset.testBlock = "";
    block.style.height = `${height}px`;
    rows.at(-1).querySelector("p").after(block);
  }, BLOCK);
  await settle(page);
  await toGap(page, gap);
  const at = await history(page).evaluate(
    (e) => e.scrollHeight - e.clientHeight - e.scrollTop,
  );
  expect(Math.abs(at - gap)).toBeLessThan(2);
}

// Wheel one notch toward older rows. Right after the first glide write that
// moves at least STEP px from the last scroll event's offset, in the same
// frame, swap the block for a shorter one, as a content change would, so the
// new scroll end lands halfway between that offset and the write. Measuring
// the step from the end undoes half of it; the scroll range caps any larger
// error. Steps depend on frame timing, so this waits for one long enough
// rather than counting frames. Returns the last sampled offset, the write and
// the scroll maximum at Virtua's list-height commit, or no commit when no
// step was long enough.
const glideAndShrink = (page, id) =>
  history(page).evaluate(
    async (e, [id, deltaY, height, minimum]) => {
      const list = e.querySelector("ol");
      let sampled = e.scrollTop;
      let written;
      let scrolls = 0;
      e.addEventListener("scroll", () => {
        if (written !== undefined) scrolls++;
        sampled = e.scrollTop;
      });
      let before;
      let commit;
      new MutationObserver(() => {
        if (written !== undefined && !commit && list.style.height !== before)
          commit = {
            scrolls,
            sampled,
            written,
            maximum: e.scrollHeight - e.clientHeight,
          };
      }).observe(list, { attributes: true, attributeFilter: ["style"] });
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY,
      });
      Object.defineProperty(event, "timeStamp", {
        value: window.__wheelGesture(),
      });
      e.querySelector(`[data-message-id="${id}"] p`).dispatchEvent(event);
      await new Promise((resolve) => {
        let frames = 0;
        // Registered after the glide's own callback each frame: runs after
        // its write.
        const step = () => {
          if (sampled - e.scrollTop < minimum)
            return ++frames < 30 ? requestAnimationFrame(step) : resolve();
          const block = e.querySelector("[data-test-block]");
          const shrink =
            e.scrollHeight - e.clientHeight - (sampled + e.scrollTop) / 2;
          const shorter = document.createElement("div");
          shorter.style.height = `${height - shrink}px`;
          before = list.style.height;
          written = e.scrollTop;
          block.replaceWith(shorter);
          resolve();
        };
        requestAnimationFrame(step);
      });
      // Virtua commits the new height from a ResizeObserver callback.
      for (let frame = 0; !commit && frame < 10; frame++)
        await new Promise(requestAnimationFrame);
      return { prevented: event.defaultPrevented, commit };
    },
    [id, -NOTCH, BLOCK, STEP],
  );

test("a held reader keeps a smooth scroll toward older rows when a row shrinks in its frame", async ({
  page,
  app,
}) => {
  await hold(page, app);
  try {
    await nearEnd(page, 200);
    const reader = await anchor(page);
    const { prevented, commit } = await glideAndShrink(page, reader.id);
    expect(prevented).toBe(true);
    expect(
      commit,
      `a glide step of ${STEP}px, then a list commit`,
    ).toBeTruthy();
    // Virtua committed the shorter list before the step's scroll event. The
    // new end stayed past the step's offset, and far enough below the last
    // scroll event's offset that measuring from the end would move the row.
    expect(commit.scrolls).toBe(0);
    expect(commit.written).toBeLessThan(commit.maximum - 1);
    expect(commit.sampled - commit.maximum).toBeGreaterThan(5);
    await settle(page);
    // The whole notch moves the reader's row down.
    await expectAnchor(page, { ...reader, y: reader.y + NOTCH });
  } finally {
    await page.mouse.up();
  }
});
