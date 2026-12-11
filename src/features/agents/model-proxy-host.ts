import type { Context } from "@deepseek-ai/cordis";

/** One listener per upstream and community for the harness's entire activation, independent of
 * transform plugins. A later turn can retry a failed listener opening. */
export function modelProxyEndpoints(ctx: Context, harness: string) {
  const listeners = new Map<string, Promise<string>>();
  const endpoint = (upstream: string, community?: string): Promise<string> => {
    const key = JSON.stringify([upstream, community]);
    let opening = listeners.get(key);
    if (!opening) {
      const serve = ctx.host.serveModelProxy?.bind(ctx.host);
      if (!serve) throw new Error("This Buzz host cannot serve model proxies");
      const pending = serve(upstream, (request) =>
        ctx.agents.dispatchModelProxy(
          harness,
          community ? { ...request, community } : request,
        ),
      ).then((server) => {
        void server.closed?.then(forget);
        return server.url;
      });
      function forget() {
        if (listeners.get(key) === pending) listeners.delete(key);
      }
      listeners.set(key, pending);
      void pending.catch(forget);
      opening = pending;
    }
    return opening;
  };
  return Object.assign(endpoint, {
    active: () => ctx.agents.hasModelProxy?.(harness) === true,
  });
}
