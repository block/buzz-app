import type { Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { PeleError, type RenderOptions, renderAsync } from "pele/lazy";

// Matches MermaidDiagram.tsx so any diagram the UI would reject is caught
// before it is published.
const RENDER_OPTIONS: RenderOptions = {
  links: false,
  images: false,
  outputLimit: 250_000,
};

function mermaidBlocks(markdown: string): string[] {
  if (!/mermaid/i.test(markdown)) return [];
  const tree: Root = fromMarkdown(markdown);
  const blocks: string[] = [];
  const stack: Array<Root | RootContent> = [tree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.type === "code" && node.lang?.toLowerCase() === "mermaid") {
      blocks.push(node.value);
      continue;
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        if (child) stack.push(child as RootContent);
      }
    }
  }
  return blocks;
}

/** Validates every fenced `mermaid` code block in `markdown` against Pele.
 * Throws a recovery hint when any block would fail to render in Buzz. */
export async function checkMermaid(markdown: string): Promise<void> {
  const blocks = mermaidBlocks(markdown);
  if (!blocks.length) return;

  const failures: Array<{ index: number; message: string }> = [];
  for (let i = 0; i < blocks.length; i++) {
    const code = blocks[i] ?? "";
    if (!code.trim()) {
      failures.push({ index: i + 1, message: "Empty mermaid code block." });
      continue;
    }
    try {
      await renderAsync(code, RENDER_OPTIONS);
    } catch (error) {
      failures.push({
        index: i + 1,
        message:
          error instanceof PeleError
            ? error.message
            : error instanceof Error
              ? error.message
              : "This diagram couldn't be drawn.",
      });
    }
  }

  if (!failures.length) return;
  const label = (n: number) =>
    blocks.length === 1 ? "Mermaid diagram" : `Mermaid diagram #${n}`;
  const details = failures
    .map(
      ({ index, message }) => `${label(index)} failed to render:\n${message}`,
    )
    .join("\n\n");
  throw new Error(
    `${details}\n\nNothing was published. Fix the Mermaid syntax (or use a plain code fence if you meant to quote invalid syntax) and retry.`,
  );
}
