// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import { USAGE_CARD, usageOn } from "../../features/agents/standalone-sessions";
import { localization } from "../../features/localization/service";
import { apply } from "./index";
import manifest from "./manifest.json";

afterEach(() => {
  localization.setLocale("en-US");
});

it("registers the card runtimes ask before they record a one-off turn", () => {
  const registered: string[] = [];
  apply({
    settingsCards: {
      register: (card: { id: string }) => {
        registered.push(`${manifest.id}/${card.id}`);
        return () => {};
      },
    },
    conversation: { registerTool: () => {} },
    effect: (body: () => () => void) => body(),
  } as never);
  expect(registered).toEqual([USAGE_CARD]);
  const cards = new Set<string>();
  const on = usageOn({ has: (key) => cards.has(key) });
  expect(on()).toBe(false);
  cards.add(USAGE_CARD);
  expect(on()).toBe(true);
});

it("renames the Usage card when the language changes", () => {
  // Observe the contribution's current title — the value Settings search
  // matches — through a store-shaped mock instead of counting register /
  // disposer calls, which are internal registry operations, not an I/O
  // boundary (AGENTS.md).
  const current = new Map<string, string>();
  const cleanups: (() => void)[] = [];
  apply({
    settingsCards: {
      register: (card: { id: string; title: string }) => {
        current.set(card.id, card.title);
        return () => {
          if (current.get(card.id) === card.title) current.delete(card.id);
        };
      },
    },
    conversation: { registerTool: () => {} },
    effect: (body: () => () => void) => void cleanups.push(body()),
  } as never);
  expect(current.get("usage")).toBe("Usage");
  localization.setLocale("ru-RU");
  expect(current.get("usage")).toBe("Использование");
  for (const cleanup of cleanups) cleanup();
});
