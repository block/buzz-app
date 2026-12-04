// Lets another plugin reuse the `@` people picker for its own syntax, such as
// `@.name`: it names the characters typed after `@` and the text a pick
// inserts. Everything else (search, ranking, the rows) stays this plugin's.
import type { CompletionContext } from "../../features/conversation/contracts";

/** A person picked from the `@` chooser under a variant. */
export type MentionVariantPerson = Readonly<{ pubkey: string; name: string }>;

/** Preview: expect it to change. */
export type MentionVariant = Readonly<{
  id: string;
  /** Typed right after `@`, such as "." for `@.name`: 1 to 3 characters, with
   * no whitespace or `@`. */
  suffix: string;
  /** The plain text that replaces `@<suffix><query>` when `person` is picked
   * in `context`'s composer: the same context a completion's `match` gets,
   * with `inviteAgents` false. Anything but a non-empty single-line string
   * leaves that person out. */
  insert(
    person: MentionVariantPerson,
    context: CompletionContext,
  ): string | undefined;
}>;

/** Preview: expect it to change. */
export type MentionVariants = Readonly<{
  /** Serves `variant` until the returned function is called. When two share a
   * suffix, the one registered first is used. */
  register(variant: MentionVariant): () => void;
}>;

export function createMentionVariants() {
  const registered: MentionVariant[] = [];
  const service: MentionVariants = {
    register(variant) {
      if (
        !variant ||
        typeof variant.insert !== "function" ||
        typeof variant.suffix !== "string" ||
        !/^[^\s@]{1,3}$/u.test(variant.suffix)
      )
        throw new Error(
          "A mention variant needs a suffix of 1 to 3 characters, without whitespace or @, and an insert function",
        );
      const entry = { ...variant };
      registered.push(entry);
      return () => {
        const index = registered.indexOf(entry);
        if (index >= 0) registered.splice(index, 1);
      };
    },
  };
  return {
    service,
    /** Registered suffixes, longest first. */
    suffixes: () =>
      [...new Set(registered.map((v) => v.suffix))].sort(
        (a, b) => b.length - a.length,
      ),
    /** The variant serving exactly `suffix`, if any. */
    find: (suffix: string) => registered.find((v) => v.suffix === suffix),
  };
}
export type MentionVariantRegistry = ReturnType<typeof createMentionVariants>;

/** The variant's text for `person`, or undefined when it has none to give. */
export function variantInsert(
  variant: MentionVariant,
  person: MentionVariantPerson,
  context: CompletionContext,
) {
  try {
    const text: unknown = variant.insert(
      { pubkey: person.pubkey, name: person.name },
      context,
    );
    return typeof text === "string" && text.trim() && !/[\r\n]/u.test(text)
      ? text
      : undefined;
  } catch {
    return undefined;
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    mentionVariants: MentionVariants;
  }
}
