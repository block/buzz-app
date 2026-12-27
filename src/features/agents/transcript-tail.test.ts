// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { readGrowing, type TranscriptTails } from "./transcript-tail";

const line = `${"x".repeat(1023)}\n`;
/** Three pages of 2 MiB. */
const bytes = new TextEncoder().encode(line.repeat(6 << 10));
const page = async (start: number, end: number) => {
  const read = bytes.subarray(start, end);
  const lines = start + read.lastIndexOf(10) + 1;
  return {
    bytes: read,
    size: bytes.length,
    prefixSha256: createHash("sha256")
      .update(bytes.subarray(0, lines))
      .digest("hex"),
  };
};
const file = (signal?: AbortSignal) => ({
  readPage: vi.fn(page),
  readWhole: vi.fn(async () => bytes),
  limit: 50 << 20,
  unread: () => 0,
  readOn: (length: number, text: string) => length + text.length,
  ...(signal && { signal }),
});

it("reads a page again when the file was written to during it, not the whole file", async () => {
  const growing = file();
  growing.readPage
    .mockImplementationOnce(page)
    .mockRejectedValueOnce(new Error("Transcript changed during its read"));
  const tails: TranscriptTails<number> = new Map();
  expect(await readGrowing(tails, "a", growing)).toBe(bytes.length);
  expect(growing.readPage.mock.calls.map(([start]) => start >> 20)).toEqual([
    0, 2, 2, 4,
  ]);
  expect(growing.readWhole).not.toHaveBeenCalled();
});

it("reads the file whole when a page is refused twice, or for another reason", async () => {
  const written = file();
  written.readPage.mockRejectedValue(
    new Error("Transcript changed during its read"),
  );
  expect(await readGrowing(new Map(), "a", written)).toBe(bytes.length);
  expect(written.readPage).toHaveBeenCalledTimes(2);
  expect(written.readWhole).toHaveBeenCalledOnce();

  const other = file();
  other.readPage.mockRejectedValue(new Error("Transcript prefix changed"));
  expect(await readGrowing(new Map(), "a", other)).toBe(bytes.length);
  expect(other.readPage).toHaveBeenCalledOnce();
});

it("reads no further once stopped", async () => {
  const stop = new AbortController();
  const stopped = file(stop.signal);
  stopped.readPage.mockImplementation(async (start, end) => {
    if (start) stop.abort();
    return page(start, end);
  });
  await expect(readGrowing(new Map(), "a", stopped)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(stopped.readPage).toHaveBeenCalledTimes(2);

  const late = new AbortController();
  const refused = file(late.signal);
  refused.readPage.mockImplementation(async () => {
    late.abort();
    throw new Error("Transcript prefix changed");
  });
  await expect(readGrowing(new Map(), "a", refused)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(refused.readWhole).not.toHaveBeenCalled();
});
