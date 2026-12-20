/** A conservative display-only claim from a signed individual kind-9 event. */
export function viaLabel(tags: readonly (readonly string[])[]) {
  const claims = tags.filter(([name]) => name === "buzz:via");
  if (!claims.length) return undefined;
  const tag = claims[0];
  const label = tag?.[1];
  if (
    claims.length !== 1 ||
    tag?.length !== 2 ||
    typeof label !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/.test(label) ||
    label !== label.trim()
  )
    return "automation";
  return label;
}

/** Presence alone is a display/trust signal; it is never proof of authority. */
export const hasViaClaim = (tags: readonly (readonly string[])[]) =>
  tags.some(([name]) => name === "buzz:via");
