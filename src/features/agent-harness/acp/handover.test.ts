import { afterEach, expect, it, vi } from "vitest";
import { handoverLimit } from "./handover";

const LIMIT_MS = 1000;

afterEach(() => vi.useRealTimers());

it("gives a message that waited its limit again once it reaches the front", () => {
  vi.useFakeTimers();
  const delivery = new AbortController();
  const handover = handoverLimit(delivery.signal, LIMIT_MS);
  handover.queued();
  delivery.abort(new DOMException("timed out", "TimeoutError"));
  vi.advanceTimersByTime(LIMIT_MS * 10);
  expect(handover.signal.aborted).toBe(false);
  handover.reached();
  vi.advanceTimersByTime(LIMIT_MS - 1);
  expect(handover.signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(handover.signal.aborted).toBe(true);
});
