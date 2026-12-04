import { Context } from "@deepseek-ai/cordis";
import { afterEach, expect, it } from "vitest";
import { createMentionVariants, type MentionVariant } from "./mention-variants";

let root = new Context();
afterEach(async () => {
  await root.fiber.dispose();
  root = new Context();
});

const variant = (id: string, suffix = "."): MentionVariant => ({
  id,
  suffix,
  insert: (person) => `@${suffix}${person.name}`,
});

/** A plugin that registers through the service the way the docs show. */
function consumer(value: MentionVariant) {
  return root.plugin({
    apply: (ctx: Context) => {
      ctx.inject(["mentionVariants"], (scope) => {
        scope.effect(() => scope.mentionVariants.register(value));
      });
    },
  });
}

it("serves a variant only while the plugin that registered it is active", async () => {
  const variants = createMentionVariants();
  root.plugin({
    apply: (ctx: Context) => {
      ctx.provide("mentionVariants", variants.service);
    },
  });
  const first = consumer(variant("first"));
  const second = consumer(variant("second"));
  const longer = consumer(variant("longer", ".."));
  await new Promise((resolve) => setTimeout(resolve));

  expect(variants.suffixes()).toEqual(["..", "."]);
  expect(variants.find(".")?.id).toBe("first");

  await first.dispose();
  expect(variants.find(".")?.id).toBe("second");
  await second.dispose();
  await longer.dispose();
  expect(variants.suffixes()).toEqual([]);
});

it("refuses a suffix that would take over every @", () => {
  const { service, suffixes } = createMentionVariants();
  for (const suffix of ["", " ", "@", "....", "a b"])
    expect(() => service.register(variant("bad", suffix))).toThrow();
  expect(suffixes()).toEqual([]);
});
