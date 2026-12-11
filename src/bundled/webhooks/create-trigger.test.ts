import { expect, it, vi } from "vitest";
import { createTrigger } from "./create-trigger";

it("opens the form at once for a mounted page and on mount otherwise", () => {
  const trigger = createTrigger();
  const open = vi.fn();
  trigger.fire();
  expect(trigger.available()).toBe(false);
  const stop = trigger.listen(open);
  expect(open).toHaveBeenCalledTimes(1);
  trigger.fire();
  expect(open).toHaveBeenCalledTimes(2);
  stop();
  trigger.fire();
  trigger.cancel();
  trigger.listen(open);
  expect(open).toHaveBeenCalledTimes(2);
});
