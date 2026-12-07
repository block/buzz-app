/** The longest `pronouns` a profile may share, e.g. "they/them" or "she/they". */
export const PRONOUNS_MAX_LENGTH = 40;

/** A profile's self-declared `pronouns`, trimmed, when it is a non-empty
 * string within the limit; else undefined. Never inferred from anything else. */
export function profilePronouns(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const pronouns = value.trim();
  return pronouns && pronouns.length <= PRONOUNS_MAX_LENGTH
    ? pronouns
    : undefined;
}

/** The profile content with `pronouns` set as written; clearing removes the
 * key rather than leaving an empty one. */
export function withPronouns(
  existing: Record<string, unknown>,
  pronouns: string,
): Record<string, unknown> {
  const { pronouns: _previous, ...rest } = existing;
  const next = pronouns.trim();
  return next ? { ...rest, pronouns: next } : rest;
}
