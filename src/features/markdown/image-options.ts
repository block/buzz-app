import type { RelaySession } from "../relay/session";

export type MarkdownImageOptions = {
  session?: Pick<RelaySession, "media"> | undefined;
};
