// Self-contained, data-only external plugin. The host owns reaction delivery.
export const inject = ["conversation"];

export function apply(ctx) {
  if (typeof ctx.conversation.registerQuickReactions !== "function") {
    throw new Error("Quick reactions require a newer version of Buzz.");
  }
  ctx.conversation.registerQuickReactions({
    id: "defaults",
    emojis: ["👍", "❤️", "😂"],
  });
}
