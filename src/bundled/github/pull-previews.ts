import { Service, type Context } from "@deepseek-ai/cordis";
import type { ComponentType, ReactNode } from "react";
import { createContributions } from "../../plugins/contributions";

export type PullPreviewRow = Readonly<{
  id: string;
  label: string;
  status: string;
  tone: "success" | "pending" | "failure" | "neutral";
  url?: string;
}>;

export type PullPreviewProvider = Readonly<{
  id: string;
  component: ComponentType<{
    url: string;
    headSha: string | undefined;
    renderRows(rows: readonly PullPreviewRow[]): ReactNode;
  }>;
}>;

export type GitHubPullPreviews = {
  register(provider: PullPreviewProvider): void;
};

declare module "@deepseek-ai/cordis" {
  interface Context {
    githubPullPreviews: GitHubPullPreviews;
  }
}

export class PullPreviewProviders
  extends Service
  implements GitHubPullPreviews
{
  private readonly providers;

  constructor(ctx: Context) {
    super(ctx, "githubPullPreviews");
    this.providers = createContributions<PullPreviewProvider>(ctx);
  }

  snapshot = () => this.providers.snapshot();
  subscribe = (listener: () => void) => this.providers.subscribe(listener);

  register(provider: PullPreviewProvider) {
    if (
      typeof provider?.id !== "string" ||
      !provider.id ||
      typeof provider.component !== "function"
    )
      throw new Error("A pull preview provider needs an id and component");
    this.providers.register(this.ctx, provider);
  }
}
