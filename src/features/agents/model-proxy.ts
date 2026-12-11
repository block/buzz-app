import type { Context } from "@deepseek-ai/cordis";
import { createContributions } from "../../plugins/contributions";
import { modelProxyRecovery } from "./model-proxy-recovery";
import { withTimeout } from "../../plugins/timeout";

/** Native wire body without authentication headers. Path is relative to upstream. */
export type ModelProxyRequest = Readonly<{
  path: string;
  body: string;
  /** The agent's community relay URL, supplied by the harness when known. */
  community?: string;
}>;
/** A complete local response. Credentials and upstream headers stay with Buzz. */
export type ModelProxyResponse = Readonly<{
  contentType: "text/event-stream" | "application/json";
  body: string;
}>;
export type ModelProxyResult = string | ModelProxyResponse;

/** A request transformation, looked up anew for every model request. */
export type AgentModelProxy = Readonly<{
  id: string;
  harness: string;
  run(
    request: ModelProxyRequest,
  ): Promise<ModelProxyResult | undefined> | ModelProxyResult | undefined;
}>;

export class ModelProxyFailure extends Error {
  constructor(
    readonly code:
      | "callback_failed"
      | "callback_timeout"
      | "invalid_body"
      | "output_too_large",
    readonly pluginId: string,
  ) {
    super(`Plugin model proxy ${pluginId} failed (${code})`);
  }
}

export function createModelProxies(root: Context) {
  const contributions = createContributions<AgentModelProxy>(root);
  return {
    register(ctx: Context, proxy: AgentModelProxy) {
      if (!ctx.pluginOwner?.modelProxies?.includes(proxy.harness))
        throw new Error(
          `Declare host.modelProxies access for ${proxy.harness}`,
        );
      if (typeof proxy.run !== "function")
        throw new Error("A proxy needs a callback");
      contributions.register(ctx, proxy);
    },
    active(harness: string) {
      return contributions
        .snapshot()
        .some((entry) => entry.harness === harness);
    },
    async dispatch(harness: string, request: ModelProxyRequest) {
      // Snapshot before awaiting. An admitted callback finishes even after unload.
      const handlers = contributions
        .snapshot()
        .filter((p) => p.harness === harness)
        .sort((a, b) => a.key.localeCompare(b.key));
      const groups = new Map<string, typeof handlers>();
      for (const handler of handlers) {
        const group = groups.get(handler.pluginId) ?? [];
        group.push(handler);
        groups.set(handler.pluginId, group);
      }
      const deadline = Date.now() + 25000;
      let body = request.body;
      let pluginsRemaining = groups.size;
      plugins: for (const [pluginId, group] of groups) {
        const original = body;
        let policy: ReturnType<typeof modelProxyRecovery>;
        try {
          policy = modelProxyRecovery(pluginId);
        } catch {
          throw new ModelProxyFailure("callback_failed", pluginId);
        }
        // A bypass must leave time for the remaining plugins.
        const now = Date.now();
        const pluginDeadline = policy.fallback
          ? now + (deadline - now) / pluginsRemaining
          : deadline;
        pluginsRemaining--;
        for (const handler of group) {
          for (let attempt = 0; ; attempt++) {
            try {
              const next = await withTimeout(
                Promise.resolve().then(() => handler.run({ ...request, body })),
                "Model proxy callback timed out",
                Math.max(1, pluginDeadline - Date.now()),
              );
              if (next !== undefined) {
                const output = typeof next === "string" ? next : next?.body;
                if (
                  typeof output !== "string" ||
                  (typeof next !== "string" &&
                    next.contentType !== "text/event-stream" &&
                    next.contentType !== "application/json")
                )
                  throw new ModelProxyFailure("invalid_body", pluginId);
                if (
                  new TextEncoder().encode(output).byteLength >
                  64 * 1024 * 1024
                )
                  throw new ModelProxyFailure("output_too_large", pluginId);
                if (typeof next !== "string") return next;
                body = next;
              }
              break;
            } catch (cause) {
              const code =
                cause instanceof ModelProxyFailure
                  ? cause.code
                  : cause instanceof Error &&
                      cause.message === "Model proxy callback timed out"
                    ? "callback_timeout"
                    : "callback_failed";
              const error = new ModelProxyFailure(code, pluginId);
              const retry =
                policy.retry && attempt === 0 && code !== "callback_timeout";
              console.warn("Buzz model proxy failure", {
                plugin: pluginId,
                code,
                attempt: attempt + 1,
                action: retry ? "retry" : policy.fallback ? "bypass" : "stop",
              });
              if (retry) continue;
              if (!policy.fallback) throw error;
              body = original;
              continue plugins;
            }
          }
        }
      }
      return body;
    },
  };
}
