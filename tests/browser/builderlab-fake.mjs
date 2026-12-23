const json = (value, status = 200) => ({
  status,
  headers: {},
  body: JSON.stringify(value),
});

// A signed-in Builderlab account with remote agents whose global instructions
// the fake server keeps in memory, so a reload reads back what was saved.
export async function fakeBuilderlab(
  page,
  instructions = "Always cite sources.",
) {
  const server = { instructions, saves: [] };
  // Route fulfilment cannot hold a stream open, and a closed one reads as a
  // dropped connection, so the page's Builderlab event stream is a stub that
  // reports this signed-in account once and stays open.
  await page.addInitScript(
    (state) => {
      const Real = window.EventSource;
      // biome-ignore lint/complexity/useArrowFunction: the page calls it with `new`.
      const Stub = function (url, init) {
        if (!String(url).endsWith("/api/builderlab/events"))
          return new Real(url, init);
        const target = new EventTarget();
        const stub = Object.assign(target, {
          url,
          readyState: 1,
          onmessage: null,
          onerror: null,
          onopen: null,
          close() {},
        });
        setTimeout(() => {
          const event = new MessageEvent("message", {
            data: JSON.stringify(state),
          });
          stub.onmessage?.(event);
          target.dispatchEvent(event);
        });
        return stub;
      };
      Object.assign(Stub, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
      window.EventSource = Stub;
    },
    {
      revision: "fixture",
      pending: false,
      auth: {
        subject: "owner",
        email: "owner@example.com",
        expiresAt: "2030-01-01T00:00:00Z",
        capabilities: { can_use_remote_agents: true },
      },
    },
  );
  await page.route("**/api/builderlab/capabilities**", (route) =>
    route.fulfill({
      json: {
        revision: "fixture",
        capabilities: { can_use_remote_agents: true },
      },
    }),
  );
  await page.route("**/api/builderlab/request", async (route) => {
    const input = route.request().postDataJSON();
    const body = input.body ? JSON.parse(input.body) : {};
    const route_ = String(input.path).split("/").at(-1);
    if (route_ === "list-agents")
      return route.fulfill({ json: json({ status: 1, agents: [] }) });
    if (route_ === "get-remote-agent-settings")
      return route.fulfill({
        json: json({ settings: { global_instructions: server.instructions } }),
      });
    if (route_ === "save-remote-agent-settings") {
      server.saves.push(body);
      server.instructions = body.settings.global_instructions;
      return route.fulfill({
        json: json({ settings: { global_instructions: server.instructions } }),
      });
    }
    return route.fulfill({ json: json({}, 404) });
  });
  return server;
}
