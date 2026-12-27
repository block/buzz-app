export function reasoningPublicText(item: {
  type: string;
  summary?: unknown;
  content?: unknown;
}): string {
  if (item.type !== "reasoning") return "";
  const texts = (part: unknown) =>
    Array.isArray(part) ? part.map(String).filter(Boolean) : [];
  const summary = texts(item.summary);
  const content = texts(item.content).filter((t) => !summary.includes(t));
  return [...summary, ...content].join("\n\n").trim();
}
