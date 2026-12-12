import { LIVE_PROGRESS_LIMIT } from "../../features/agents/local-activity";

/** Offered only by native Goose; no relay or generic agent API operation. */
export const LIVE_PROGRESS_TOOL = {
  name: "progress",
  description:
    "Replace the short live progress line for this request on the owner's device. Does not send a chat message.",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", minLength: 1, maxLength: LIVE_PROGRESS_LIMIT },
    },
    required: ["text"],
    additionalProperties: false,
  },
} as const;
