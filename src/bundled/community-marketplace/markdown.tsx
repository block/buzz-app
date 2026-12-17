// biome-ignore-all lint/suspicious/noArrayIndexKey: Parsed Markdown has no identity beyond its position.
import { listingInline as inline } from "../../features/marketplace/listing-inline";
import type { Context } from "@deepseek-ai/cordis";

type ReactLike = Context["react"];
type Node = ReturnType<ReactLike["createElement"]> | string;

const BULLET = /^\s*[-*] /;
const NUMBERED = /^\s*\d+[.)] /;
const HEADING = /^(#{1,6}) +(.*)$/;
const FENCE = /^\s*```/;

// Just enough Markdown for listing descriptions; everything renders as React text,
// never as HTML.
export function createMarkdown() {
  const items = (lines: string[], marker: RegExp) => {
    const out: string[] = [];
    for (const line of lines)
      if (marker.test(line)) out.push(line.replace(marker, ""));
      else if (out.length) out[out.length - 1] += ` ${line.trim()}`;
    return out;
  };

  return function Markdown({
    text,
    inline: isInline,
  }: {
    text: string;
    inline?: boolean;
  }) {
    if (isInline) return <>{inline(text)}</>;
    const lines = text.trim().split("\n");
    const blocks: Node[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (!line.trim()) {
        i++;
        continue;
      }
      if (FENCE.test(line)) {
        const code: string[] = [];
        for (i++; i < lines.length && !FENCE.test(lines[i] ?? ""); i++)
          code.push(lines[i] ?? "");
        i++;
        blocks.push(
          <pre key={blocks.length}>
            <code>{code.join("\n")}</code>
          </pre>,
        );
        continue;
      }
      const heading = HEADING.exec(line);
      if (heading) {
        i++;
        blocks.push(<h4 key={blocks.length}>{inline(heading[2] ?? "")}</h4>);
        continue;
      }
      const marker = BULLET.test(line)
        ? BULLET
        : NUMBERED.test(line)
          ? NUMBERED
          : null;
      const run: string[] = [];
      while (
        i < lines.length &&
        (lines[i] ?? "").trim() &&
        !FENCE.test(lines[i] ?? "") &&
        !HEADING.test(lines[i] ?? "")
      )
        run.push(lines[i++] ?? "");
      if (marker) {
        const List = marker === BULLET ? "ul" : "ol";
        blocks.push(
          <List key={blocks.length}>
            {items(run, marker).map((item, key) => (
              <li key={key}>{inline(item)}</li>
            ))}
          </List>,
        );
      } else blocks.push(<p key={blocks.length}>{inline(run.join(" "))}</p>);
    }
    return <>{blocks}</>;
  };
}
