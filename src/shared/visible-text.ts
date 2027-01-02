// What block/buzz `validate_agent_definition_text` admits: what a person
// reviews is what they get, so text without a visible glyph is refused, apart
// from the joiners and selectors that compose an emoji. These are the Unicode
// Default_Ignorable_Code_Point ranges.
const IGNORABLE: [number, number][] = [
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfff8],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];
const ignorable = (char: string) => {
  const code = char.codePointAt(0) ?? 0;
  return IGNORABLE.some(([from, to]) => code >= from && code <= to);
};
const pictographic = (char = "") => /^\p{Extended_Pictographic}$/u.test(char);
const modifier = (char = "") => /^[\u{1F3FB}-\u{1F3FF}]$/u.test(char);

/** The first control, invisible or formatting character in `value`, if any.
 * Emoji joiners and selectors are allowed, and so are line breaks and tabs
 * with `layout`. */
export function invisibleCharacter(
  value: string,
  layout: boolean,
): string | undefined {
  const chars = Array.from(value);
  return chars.find((char, index) => {
    // A joiner follows an emoji, past its selectors and skin tones.
    let base = index - 1;
    if (char === "‍") while (chars[base] === "️" || modifier(chars[base])) base--;
    const emoji =
      char === "️"
        ? /^[#*0-9]$/.test(chars[index - 1] ?? "") ||
          pictographic(chars[index - 1])
        : char === "‍" &&
          pictographic(chars[base]) &&
          pictographic(chars[index + 1]);
    return (
      (/\p{Cc}/u.test(char) && !(layout && (char === "\n" || char === "\t"))) ||
      (ignorable(char) && !emoji)
    );
  });
}
