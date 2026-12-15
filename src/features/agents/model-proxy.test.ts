import { Context } from "@deepseek-ai/cordis";
import { afterEach, expect, it, vi } from "vitest";
import { modelProxyEndpoints } from "./model-proxy-host";
import { createModelProxies } from "./model-proxy";

it("requires a grant, chains active transforms and passes through after disposal", async () => {
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const registry = createModelProxies(root);
  const request = { path: "/v1/messages", body: "original" };
  expect(() =>
    registry.register(root, {
      id: "x",
      harness: "claude/type",
      run: () => "bad",
    }),
  ).toThrow("Declare host.modelProxies");
  expect(await registry.dispatch("claude/type", request)).toBe("original");
  const fiber = root
    .extend({
      pluginOwner: {
        id: "trimmer",
        revision: "1",
        modelProxies: ["claude/type"],
      },
    })
    .plugin((ctx) => {
      registry.register(ctx, {
        id: "b",
        harness: "claude/type",
        run: ({ body }) => `${body}b`,
      });
      registry.register(ctx, {
        id: "a",
        harness: "claude/type",
        run: ({ body }) => `${body}a`,
      });
    });
  await fiber.await();
  expect(await registry.dispatch("claude/type", request)).toBe("originalab");
  expect(await registry.dispatch("other/type", request)).toBe("original");
  await fiber.dispose();
  expect(await registry.dispatch("claude/type", request)).toBe("original");
  await root.fiber.dispose();
});

it("finishes an admitted transform across replacement and propagates failures", async () => {
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const registry = createModelProxies(root);
  let release!: (body: string) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const owner = root.extend({
    pluginOwner: { id: "trimmer", revision: "1", modelProxies: ["codex/type"] },
  });
  const fiber = owner.plugin((ctx) =>
    registry.register(ctx, {
      id: "trim",
      harness: "codex/type",
      run: () => {
        entered();
        return pending;
      },
    }),
  );
  await fiber.await();
  const request = { path: "/responses", body: "original" };
  const admitted = registry.dispatch("codex/type", request);
  await started;
  await fiber.dispose();
  const replacement = owner.plugin((ctx) =>
    registry.register(ctx, {
      id: "trim",
      harness: "codex/type",
      run: () => {
        throw new Error("failed");
      },
    }),
  );
  await replacement.await();
  release("trimmed");
  expect(await admitted).toBe("trimmed");
  await expect(registry.dispatch("codex/type", request)).rejects.toThrow(
    "Plugin model proxy trimmer failed (callback_failed)",
  );
  await root.fiber.dispose();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  { retry: true, fallback: false, failures: 1, expected: "trimmed", calls: 2 },
  { retry: false, fallback: true, failures: 2, expected: "original", calls: 1 },
  { retry: true, fallback: true, failures: 2, expected: "original", calls: 2 },
])(
  "recovers with $retry retry and $fallback fallback",
  async ({ retry, fallback, failures, expected, calls }) => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ retry, fallback }),
    });
    const root = new Context();
    root.provide("pluginStatus", {
      isActive: () => true,
      subscribe: () => () => {},
    });
    const registry = createModelProxies(root);
    const run = vi.fn(() => {
      if (failures-- > 0)
        throw new Error("private request text and credentials");
      return "trimmed";
    });
    const fiber = root
      .extend({
        pluginOwner: {
          id: "trimmer",
          revision: "1",
          modelProxies: ["claude/type"],
        },
      })
      .plugin((ctx) => {
        registry.register(ctx, { id: "trim", harness: "claude/type", run });
      });
    await fiber.await();
    expect(
      await registry.dispatch("claude/type", {
        path: "/messages",
        body: "original",
      }),
    ).toBe(expected);
    expect(run).toHaveBeenCalledTimes(calls);
    await root.fiber.dispose();
  },
);

it("attributes timeout without retrying a callback still running", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ retry: true, fallback: false }),
  });
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const registry = createModelProxies(root);
  const run = vi.fn(() => new Promise<string>(() => {}));
  const fiber = root
    .extend({
      pluginOwner: {
        id: "trimmer",
        revision: "1",
        modelProxies: ["claude/type"],
      },
    })
    .plugin((ctx) =>
      registry.register(ctx, { id: "trim", harness: "claude/type", run }),
    );
  await fiber.await();
  const call = registry.dispatch("claude/type", {
    path: "/messages",
    body: "original",
  });
  const assertion = expect(call).rejects.toMatchObject({
    code: "callback_timeout",
    pluginId: "trimmer",
  });
  await vi.advanceTimersByTimeAsync(25000);
  await assertion;
  expect(run).toHaveBeenCalledTimes(1);
  await root.fiber.dispose();
});

it("bypasses only the failed plugin and keeps other transforms and diagnostics private", async () => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      key.endsWith(":b")
        ? JSON.stringify({ retry: true, fallback: true })
        : null,
  });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const registry = createModelProxies(root);
  const failed = vi.fn(() => {
    throw new Error("secret-body Bearer secret");
  });
  for (const [id, run] of [
    ["a", ({ body }: { body: string }) => `${body}a`],
    ["b", failed],
    ["c", ({ body }: { body: string }) => `${body}c`],
  ] as const) {
    await root
      .extend({
        pluginOwner: { id, revision: "1", modelProxies: ["claude/type"] },
      })
      .plugin((ctx) =>
        registry.register(ctx, {
          id: "transform",
          harness: "claude/type",
          run,
        }),
      )
      .await();
  }
  try {
    expect(
      await registry.dispatch("claude/type", {
        path: "/messages",
        body: "original",
      }),
    ).toBe("originalac");
    expect(failed).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenNthCalledWith(2, {
      path: "/messages",
      body: "originala",
    });
    expect(JSON.stringify(warning.mock.calls)).not.toContain("secret");
    expect(warning).toHaveBeenLastCalledWith("Buzz model proxy failure", {
      plugin: "b",
      code: "callback_failed",
      attempt: 2,
      action: "bypass",
    });
  } finally {
    warning.mockRestore();
    await root.fiber.dispose();
  }
});

it("discards all changes of a failed plugin and skips its remaining callbacks", async () => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      key.endsWith(":b")
        ? JSON.stringify({ retry: false, fallback: true })
        : null,
  });
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const registry = createModelProxies(root);
  const remaining = vi.fn(() => "must not run");
  for (const [id, transforms] of [
    ["a", [({ body }: { body: string }) => `${body}a`]],
    [
      "b",
      [
        ({ body }: { body: string }) => `${body}partial`,
        () => {
          throw new Error("failed");
        },
        remaining,
      ],
    ],
    ["c", [({ body }: { body: string }) => `${body}c`]],
  ] as const) {
    await root
      .extend({
        pluginOwner: { id, revision: "1", modelProxies: ["claude/type"] },
      })
      .plugin((ctx) =>
        transforms.forEach((run, index) => {
          registry.register(ctx, {
            id: String(index),
            harness: "claude/type",
            run,
          });
        }),
      )
      .await();
  }
  try {
    expect(
      await registry.dispatch("claude/type", {
        path: "/messages",
        body: "original",
      }),
    ).toBe("originalac");
    expect(remaining).not.toHaveBeenCalled();
  } finally {
    await root.fiber.dispose();
  }
});

it.each([false, true])(
  "recovers from oversized UTF-8 output with fallback %s",
  async (fallback) => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ retry: false, fallback }),
    });
    const root = new Context();
    root.provide("pluginStatus", {
      isActive: () => true,
      subscribe: () => () => {},
    });
    const registry = createModelProxies(root);
    const oversized = "é".repeat(32 * 1024 * 1024 + 1);
    await root
      .extend({
        pluginOwner: {
          id: "large",
          revision: "1",
          modelProxies: ["claude/type"],
        },
      })
      .plugin((ctx) =>
        registry.register(ctx, {
          id: "large",
          harness: "claude/type",
          run: () => oversized,
        }),
      )
      .await();
    try {
      const call = registry.dispatch("claude/type", {
        path: "/messages",
        body: "original",
      });
      const outcome = await call.then(
        (body) => ({ original: body === "original" }),
        (error) => ({ code: error.code, pluginId: error.pluginId }),
      );
      expect(outcome).toEqual(
        fallback
          ? { original: true }
          : { code: "output_too_large", pluginId: "large" },
      );
    } finally {
      await root.fiber.dispose();
    }
  },
);

it.each([true, false])(
  "leaves time for later plugins with bypass %s",
  async (fallback) => {
    vi.useFakeTimers();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) =>
        key.endsWith(":a") ? JSON.stringify({ retry: true, fallback }) : null,
    });
    const root = new Context();
    root.provide("pluginStatus", {
      isActive: () => true,
      subscribe: () => () => {},
    });
    const registry = createModelProxies(root);
    const stalled = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          if (!fallback) setTimeout(() => resolve("trimmed"), 20000);
        }),
    );
    for (const [id, run] of [
      ["a", stalled],
      [
        "b",
        ({ body }: { body: string }) =>
          new Promise<string>((resolve) =>
            setTimeout(() => resolve(`${body}healthy`), 10),
          ),
      ],
    ] as const) {
      await root
        .extend({
          pluginOwner: { id, revision: "1", modelProxies: ["claude/type"] },
        })
        .plugin((ctx) =>
          registry.register(ctx, {
            id: "transform",
            harness: "claude/type",
            run,
          }),
        )
        .await();
    }
    try {
      const result = registry
        .dispatch("claude/type", { path: "/messages", body: "original" })
        .then(
          (body) => ({ body }),
          (error) => ({ plugin: error.pluginId, code: error.code }),
        );
      await vi.advanceTimersByTimeAsync(25020);
      expect(await result).toEqual({
        body: fallback ? "originalhealthy" : "trimmedhealthy",
      });
      expect(stalled).toHaveBeenCalledTimes(1);
    } finally {
      await root.fiber.dispose();
    }
  },
);

it("keeps proxy listeners scoped to their originating communities", async () => {
  const dispatch = vi.fn(async () => "original");
  const serve = vi.fn(
    async (
      _upstream: string,
      _handler: (request: { path: string; body: string }) => Promise<string>,
    ) => ({
      url: `http://127.0.0.1:9000/${serve.mock.calls.length}`,
    }),
  );
  const ctx = {
    host: { serveModelProxy: serve },
    agents: { dispatchModelProxy: dispatch },
  } as unknown as Context;
  const endpoint = modelProxyEndpoints(ctx, "codex/type");
  const upstream = "https://models.example";
  const first = "wss://first.example";
  const second = "wss://second.example";
  const firstUrl = await endpoint(upstream, { community: first });
  expect(await endpoint(upstream, { community: first })).toBe(firstUrl);
  expect(await endpoint(upstream, { community: second })).not.toBe(firstUrl);

  const request = { path: "/responses", body: "original" };
  await serve.mock.calls[0]?.[1](request);
  await serve.mock.calls[1]?.[1](request);
  expect(dispatch.mock.calls).toEqual([
    ["codex/type", { ...request, community: first }],
    ["codex/type", { ...request, community: second }],
  ]);
});

it("limits proxy callbacks to matching agents, including after a preference changes", async () => {
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const registry = createModelProxies(root);
  const run = vi.fn(() => "changed");
  let enabled = true;
  const fiber = root
    .extend({
      pluginOwner: {
        id: "scoped",
        revision: "1",
        modelProxies: ["codex/type"],
      },
    })
    .plugin((ctx) =>
      registry.register(ctx, {
        id: "decide",
        harness: "codex/type",
        appliesTo: ({ agentKey }) => enabled && agentKey === "one",
        run,
      }),
    );
  await fiber.await();
  const request = { path: "/responses", body: "original" };
  const one = { ...request, agentKey: "one" };
  const two = { ...request, agentKey: "two" };
  expect(registry.active("codex/type", one)).toBe(true);
  expect(registry.active("codex/type", two)).toBe(false);
  expect(await registry.dispatch("codex/type", two)).toBe("original");
  expect(await registry.dispatch("codex/type", one)).toBe("changed");
  enabled = false;
  expect(await registry.dispatch("codex/type", one)).toBe("original");
  expect(run).toHaveBeenCalledTimes(1);
  await root.fiber.dispose();
});
