import type { Context } from "@deepseek-ai/cordis";

/** One listener per upstream for the harness's entire activation, independent of
 * transform plugins. A later turn can retry a failed listener opening. */
export function modelProxyEndpoints(ctx: Context, harness: string) {
  const listeners = new Map<string, Promise<string>>();
  const endpoint = (upstream: string): Promise<string> => {
    let opening = listeners.get(upstream);
    if (!opening) {
      const serve = ctx.host.serveModelProxy?.bind(ctx.host);
      if (!serve) throw new Error("This Buzz host cannot serve model proxies");
      const pending = serve(upstream, (request) =>
        ctx.agents.dispatchModelProxy(harness, request),
      ).then((server) => {
        void server.closed?.then(forget);
        return server.url;
      });
      function forget() {
        if (listeners.get(upstream) === pending) listeners.delete(upstream);
      }
      listeners.set(upstream, pending);
      void pending.catch(forget);
      opening = pending;
    }
    return opening;
  };
  return Object.assign(endpoint, {
    active: () => ctx.agents.hasModelProxy?.(harness) === true,
  });
}
