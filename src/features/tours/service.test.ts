import { Context } from "@deepseek-ai/cordis";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Seen } from "../seen/service";
import { ToursService, type TourRequest } from "./service";

const welcome: TourRequest = { key: "buzz.shell/welcome", kind: "welcome" };
const sidebar: TourRequest = {
  key: "buzz.channels/sidebar",
  kind: "whats-new",
};
const plugins: TourRequest = {
  key: "buzz.plugins/marketplace",
  kind: "whats-new",
  priority: 1,
};

const roots: Context[] = [];

/** One person's Seen, which knows them once `ready`. */
function seenFor() {
  const marked = new Set<string>();
  const listeners = new Set<() => void>();
  let ready = true;
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  const seen: Seen = {
    has: (key) => (ready ? marked.has(key) : undefined),
    mark(key) {
      if (!ready || marked.has(key)) return;
      marked.add(key);
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    seen,
    marked,
    know(next: boolean) {
      ready = next;
      emit();
    },
  };
}

function toursFor(seen: Seen, created?: string) {
  const root = new Context();
  roots.push(root);
  return new ToursService(root, seen, {
    created: () => created,
    subscribe: () => () => {},
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 1, 9));
});

afterEach(async () => {
  for (const root of roots.splice(0)) await root.fiber.dispose();
  vi.useRealTimers();
});

it("gives someone new the welcome tour and none of this version's news", () => {
  const { seen, know } = seenFor();
  // Seen learns the new account a moment after first run creates it.
  know(false);
  const tours = toursFor(seen, "alice");
  tours.request(sidebar);
  tours.request(welcome);
  expect(tours.current()).toBeUndefined();
  know(true);
  vi.runAllTimers();
  expect(tours.current()).toBe(welcome.key);
  tours.end(welcome.key);
  vi.setSystemTime(new Date(2026, 11, 2, 9));
  tours.request(plugins);
  vi.runAllTimers();
  expect(tours.current()).toBeUndefined();
});

it("gives someone who used Buzz before what's new, and no welcome", () => {
  const tours = toursFor(seenFor().seen);
  tours.request(welcome);
  tours.request(sidebar);
  vi.runAllTimers();
  expect(tours.current()).toBe(sidebar.key);
});

it("shows one tour a day, the most important first, and remembers it", () => {
  const { seen, marked } = seenFor();
  const tours = toursFor(seen);
  tours.request(sidebar);
  // Tours that ask as the app opens all get a say.
  vi.advanceTimersByTime(500);
  const stop = tours.request(plugins);
  vi.runAllTimers();
  expect(tours.current()).toBe(plugins.key);
  // Withdrawn while it's on screen, it keeps its turn and resumes.
  stop();
  expect(tours.current()).toBeUndefined();
  tours.request(plugins);
  expect(tours.current()).toBe(plugins.key);
  tours.end(plugins.key);
  expect(marked.has(plugins.key)).toBe(true);
  vi.runAllTimers();
  expect(tours.current()).toBeUndefined();
  vi.setSystemTime(new Date(2026, 11, 2, 9));
  tours.request(sidebar);
  vi.runAllTimers();
  expect(tours.current()).toBe(sidebar.key);
});
