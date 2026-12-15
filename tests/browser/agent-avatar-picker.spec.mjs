import { crc32, deflateSync } from "node:zlib";
import { test, expect } from "./source-fixture.mjs";
import { watchPageErrors } from "./page-errors.mjs";

// A real 4x4 APNG: its default image is red and also its first frame, the
// one a browser shows first; a second, blue frame follows.
const apng = () => {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, crc]);
  };
  const u32 = (...values) => {
    const out = Buffer.alloc(values.length * 4);
    for (const [at, value] of values.entries())
      out.writeUInt32BE(value, at * 4);
    return out;
  };
  const pixels = (rgb) =>
    deflateSync(
      Buffer.concat(
        Array.from({ length: 4 }, () =>
          Buffer.from([0, ...Array.from({ length: 4 }, () => rgb).flat()]),
        ),
      ),
    );
  // sequence, width, height, x, y, then delay 1/10 s, dispose none, blend source.
  const control = (sequence) =>
    Buffer.concat([
      u32(sequence, 4, 4, 0, 0),
      Buffer.from([0, 1, 0, 10, 0, 0]),
    ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.concat([u32(4, 4), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("acTL", u32(2, 0)),
    chunk("fcTL", control(0)),
    chunk("IDAT", pixels([255, 0, 0])),
    chunk("fcTL", control(1)),
    chunk("fdAT", Buffer.concat([u32(2), pixels([0, 0, 255])])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

// Read the saved PNG's decoded pixels; only a real canvas paints the emoji.
const savedAlpha = async (page) => {
  const saved = page.getByRole("img", { name: "Saved avatar" });
  await expect(saved).toBeVisible();
  return saved.evaluate(async (image) => {
    await image.decode();
    const bitmap = await createImageBitmap(image);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) painted++;
    return {
      size: [bitmap.width, bitmap.height],
      corner: data[3],
      center: data[(256 * 512 + 256) * 4 + 3],
      painted,
    };
  });
};

test("saves an emoji over a transparent background in a squircle", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html");
  await page.getByRole("tab", { name: "Emoji", exact: true }).click();
  const artwork = page
    .getByRole("button", { name: "Choose emoji" })
    .locator("[data-avatar-shape]");
  await expect(artwork).toHaveAttribute("data-avatar-shape", "squircle");
  await page.screenshot({
    path: test.info().outputPath("agent-avatar-squircle.png"),
  });
  await page
    .getByRole("button", { name: "Use transparent background" })
    .click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // A cold WebKit can read a just-decoded image as blank once; read again.
  let pixels;
  await expect
    .poll(async () => {
      pixels = await savedAlpha(page);
      return pixels.center;
    })
    .toBeGreaterThan(0);
  const { size, corner, painted } = pixels;
  expect(size).toEqual([512, 512]);
  expect(corner).toBe(0);
  expect(painted).toBeLessThan(512 * 512);
});

// Each tab's box, and the strip's, in page pixels.
const strip = (page) =>
  page
    .getByRole("tablist")
    .first()
    .evaluate((list) => {
      const box = list.getBoundingClientRect();
      return {
        client: list.clientWidth,
        scroll: list.scrollWidth,
        overflow: [...list.attributes].some(({ name }) =>
          name.startsWith("data-overflow"),
        ),
        box: [box.left, box.right],
        tabs: [...list.querySelectorAll('[role="tab"]')].map((tab) => {
          const { left, right } = tab.getBoundingClientRect();
          return [left, right];
        }),
      };
    });

test("shows every avatar tab whole when they fit", async ({ page }) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html?bitties");
  await expect(page.getByRole("tab")).toHaveCount(4);
  const { client, scroll, overflow, box, tabs } = await strip(page);
  // Tabs that fit never scroll, so no edge fades over one.
  expect(scroll).toBe(client);
  expect(overflow).toBe(false);
  for (const [left, right] of tabs) {
    expect(left).toBeGreaterThanOrEqual(box[0]);
    expect(right).toBeLessThanOrEqual(box[1]);
  }
});

test("the keyboard reaches avatar tabs that don't fit", async ({ page }) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html?bitties");
  const list = page.getByRole("tablist").first();
  await list.evaluate((element) => {
    const root = element.closest(".buzz-tabs");
    root.style.width = root.style.maxWidth = "96px";
  });
  await expect
    .poll(async () => {
      const { client, scroll } = await strip(page);
      return scroll - client;
    })
    .toBeGreaterThan(0);
  await page.getByRole("tab", { name: "Gloopies" }).focus();
  for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowRight");
  const last = page.getByRole("tab", { name: "Bitties", exact: true });
  await expect(last).toBeFocused();
  await expect
    .poll(async () => {
      const { box, tabs } = await strip(page);
      const [left, right] = tabs.at(-1);
      return left >= box[0] - 0.5 && right <= box[1] + 0.5;
    })
    .toBe(true);
});

test("previews a source's animation as a still and saves it animated", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html?animated");
  await page.getByRole("tab", { name: "Animated", exact: true }).click();
  await page.getByRole("button", { name: "Use animation" }).click();
  // The pick shows its still, a PNG, wherever the draft shows.
  await expect(
    page.getByRole("img", { name: "Selected avatar" }).locator("img"),
  ).toHaveAttribute("src", /^data:image\/png;base64,/);
  await page.screenshot({
    path: test.info().outputPath("animated-source-pick.png"),
  });
  await page.getByRole("button", { name: "Save" }).click();
  // Save uploads the still and the animation and keeps both.
  await expect(page.getByRole("img", { name: "Saved avatar" })).toHaveAttribute(
    "src",
    /\/media\/[0-9a-f]{64}#buzz-anim=https%3A%2F%2F.+%2Fmedia%2F[0-9a-f]{64}$/,
  );
});

// The recorded walkthrough skips the Back step; it is covered here.
test("a chosen animation can be taken back and chosen again", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html?creator");
  await page.getByRole("tab", { name: "Creator", exact: true }).click();
  await page.getByRole("button", { name: "Design 1" }).click();
  await page.getByRole("button", { name: "Animate" }).click();
  await page.getByRole("button", { name: "Use animation" }).click();
  await expect(page.getByRole("img", { name: "Chosen design" })).toBeVisible();
  await page.getByRole("button", { name: "Back to picks" }).click();
  // Back to picks turns into Animate, still usable, so focus stays on it.
  await expect(page.getByRole("button", { name: "Animate" })).toBeFocused();
  await page.getByRole("button", { name: "Animate" }).click();
  await page.getByRole("button", { name: "Use animation" }).click();
  await expect(page.getByRole("img", { name: "Chosen design" })).toBeVisible();
});

test("a fill tab shows a too-large animation's still once chosen", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html?creator&huge");
  await page.getByRole("tab", { name: "Creator", exact: true }).click();
  await page.getByRole("button", { name: "Design 1" }).click();
  await page.getByRole("button", { name: "Animate" }).click();
  await page.getByRole("button", { name: "Use animation" }).click();
  await page.getByRole("button", { name: "Use still picture" }).press("Enter");
  // The still replaces the design that promised the animation, at full size.
  const still = page
    .getByRole("img", { name: "Selected avatar" })
    .locator("img");
  await expect(still).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect(still).toBeVisible();
  expect((await still.boundingBox())?.width).toBeGreaterThan(64);
  await expect(page.getByText("Still picture", { exact: true })).toBeVisible();
  await expect(page.getByText("This design animates once saved.")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Choose another" }),
  ).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("fill-still.png") });
  // Choose another goes with the still; focus returns to the source's tab.
  await page.getByRole("button", { name: "Choose another" }).press("Enter");
  await expect(
    page.getByRole("tab", { name: "Creator", exact: true }),
  ).toBeFocused();
});

test("a strip tab keeps focus on its tab after taking the still", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html?animated&huge");
  const tab = page.getByRole("tab", { name: "Animated", exact: true });
  await tab.click();
  await page.getByRole("button", { name: "Use animation" }).click();
  // An unanswered offer prepares nothing yet, and Save waits for it.
  await expect(page.getByText(/Too large to animate/)).toBeVisible();
  await expect(page.getByText("Preparing still picture…")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Use still picture" }).press("Enter");
  // The offer's button goes; focus lands on the source's tab, not the page.
  await expect(
    page.getByRole("img", { name: "Selected avatar" }).locator("img"),
  ).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect(tab).toBeFocused();
});

test("a still that can't be made promises no animation and keeps focus", async ({
  page,
}) => {
  await page.goto(
    "/tests/fixtures/agent-avatar-picker.html?creator&huge&broken",
  );
  const tab = page.getByRole("tab", { name: "Creator", exact: true });
  await tab.click();
  await page.getByRole("button", { name: "Design 1" }).click();
  await page.getByRole("button", { name: "Animate" }).click();
  await page.getByRole("button", { name: "Use animation" }).click();
  await page.getByRole("button", { name: "Use still picture" }).press("Enter");
  await expect(page.getByRole("alert")).toHaveText(/didn't open/);
  await expect(page.getByText("This design animates once saved.")).toBeHidden();
  await expect(page.getByText("Still picture", { exact: true })).toBeHidden();
  await expect(tab).toBeFocused();
  expect(
    await page.evaluate(() => document.activeElement !== document.body),
  ).toBe(true);
});

test("a cancelled newer upload leaves the retired pick's offer to take again", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html?creator&huge");
  // Uploads wait until the test lets them go.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).split("?")[0].endsWith("/upload"))
        await new Promise(() => {});
      return send(input, init);
    };
  });
  await page.getByRole("tab", { name: "Creator", exact: true }).click();
  await page.getByRole("button", { name: "Design 1" }).click();
  await page.getByRole("button", { name: "Animate" }).click();
  await page.getByRole("button", { name: "Use animation" }).click();
  await expect(
    page.getByRole("button", { name: "Use still picture" }),
  ).toBeVisible();
  // A newer over-cap upload's offer retires the Creator pick's.
  const huge = await page.evaluate(() => window.hugeAnimation());
  await page.getByLabel("Upload an image", { exact: true }).setInputFiles({
    name: "huge.webp",
    mimeType: "image/webp",
    buffer: Buffer.from(huge.split(",")[1], "base64"),
  });
  await expect(
    page.getByRole("button", { name: "Use still from upload" }),
  ).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Use still/ })).toHaveCount(1);
  // A click that leaves the offer unfocused, as in WebKit, still hands focus
  // on to Cancel upload.
  const offer = page.getByRole("button", { name: "Use still from upload" });
  await offer.evaluate((button) =>
    button.addEventListener("mousedown", (event) => event.preventDefault()),
  );
  await offer.click();
  await expect(
    page.getByRole("button", { name: "Cancel upload" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Cancel upload" }).click();
  // Focus moves to the upload tab, never to the page.
  await expect(
    page.getByRole("tab", { name: "Upload image", exact: true }),
  ).toBeFocused();
  expect(
    await page.evaluate(() => document.activeElement === document.body),
  ).toBe(false);
  // Nothing of the retired pick comes back as chosen.
  await expect(page.getByText("This design animates once saved.")).toBeHidden();
  await expect(page.getByText(/Too large to animate/)).toBeHidden();
  // Save with nothing chosen says why, and nothing is left unhandled.
  const errors = watchPageErrors(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(/Choose an avatar in/);
  expect(errors.unexplained()).toEqual([]);
  // Choosing the animation again offers its still again, ready to take.
  await page.getByRole("button", { name: "Use animation" }).click();
  await expect(page.getByText(/Too large to animate/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use still picture" }),
  ).toBeEnabled();
});

test("Cancel upload hands focus to the upload tab", async ({ page }) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html");
  // Uploads wait until the test lets them go.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).split("?")[0].endsWith("/upload"))
        await new Promise(() => {});
      return send(input, init);
    };
  });
  await page.getByLabel("Upload an image", { exact: true }).setInputFiles({
    name: "face.png",
    mimeType: "image/png",
    buffer: apng(),
  });
  await page.getByRole("button", { name: "Cancel upload" }).click();
  await expect(
    page.getByRole("tab", { name: "Upload image", exact: true }),
  ).toBeFocused();
});

test("focus moved by a click while the right button holds Cancel upload stays when the upload ends", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html");
  // Uploads wait until the test lets them go.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).split("?")[0].endsWith("/upload"))
        await new Promise((go) => (window.letUploadGo = go));
      return send(input, init);
    };
  });
  await page.getByLabel("Upload an image", { exact: true }).setInputFiles({
    name: "face.png",
    mimeType: "image/png",
    buffer: apng(),
  });
  const cancel = page.getByRole("button", { name: "Cancel upload" });
  await cancel.focus();
  await cancel.hover();
  await page.mouse.down({ button: "right" });
  await page.getByLabel("Name", { exact: true }).click();
  await page.mouse.up({ button: "right" });
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
  await page.evaluate(() => window.letUploadGo());
  await expect(cancel).toBeHidden();
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
});

test("uploads an animated PNG as its first frame, with no frames left", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/agent-avatar-picker.html");
  // Keep each upload's bytes as sent to the media host.
  await page.evaluate(() => {
    const send = window.fetch;
    window.sentAvatars = [];
    window.fetch = async (input, init) => {
      if (String(input).split("?")[0].endsWith("/upload"))
        window.sentAvatars.push(
          Array.from(new Uint8Array(await init.body.arrayBuffer())),
        );
      return send(input, init);
    };
  });
  const file = apng();
  expect(file.includes("acTL")).toBe(true);
  await page.getByLabel("Upload an image", { exact: true }).setInputFiles({
    name: "wave.png",
    mimeType: "image/png",
    buffer: file,
  });
  await expect
    .poll(() => page.evaluate(() => window.sentAvatars.length))
    .toBe(1);
  // The preview shows the flattened still too: its own file has no frames,
  // so it can't play the blue one.
  const preview = page.getByRole("img", { name: "Avatar preview" });
  await expect(preview).toHaveAttribute("src", /^blob:/);
  const shown = Buffer.from(
    await preview.evaluate(
      (image) =>
        new Promise((resolve) => {
          // The page's fetch only answers the media host.
          const request = new XMLHttpRequest();
          request.responseType = "arraybuffer";
          request.onload = () =>
            resolve(Array.from(new Uint8Array(request.response)));
          request.open("GET", image.src);
          request.send();
        }),
    ),
  );
  expect(shown.subarray(1, 4).toString("latin1")).toBe("PNG");
  expect(shown.includes("acTL")).toBe(false);
  const sent = Buffer.from(await page.evaluate(() => window.sentAvatars[0]));
  expect(sent.subarray(1, 4).toString("latin1")).toBe("PNG");
  expect(sent.includes("acTL")).toBe(false);
  expect(sent.includes("fdAT")).toBe(false);
  // What was sent is the red default image, not the blue frame.
  const pixel = await page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(
      new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    );
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }, Array.from(sent));
  expect(pixel).toEqual([255, 0, 0, 255]);
});
