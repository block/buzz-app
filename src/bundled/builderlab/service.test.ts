import { Context } from "@deepseek-ai/cordis";
import { createTestSession } from "./test-helpers";
import { expect, it, vi } from "vitest";
import type { AgentClient } from "./agents/client";
import type { Credential } from "./session";
import { bundledOwner, issuedOwner } from "../../plugins/provenance";
import type { OpenTarget } from "../../features/navigation/targets";
import { createProposals } from "./proposals";
import { hostedAgentSettings, INSTRUCTIONS_TARGET } from "./service";

const signedIn = (revision: string): Credential => ({
  revision,
  account: {
    subject: "user",
    email: "a@example.com",
    canUseRemoteAgents: true,
    canUseBuilderlabDecisions: false,
    canUseHostedTranscription: false,
  },
});

async function fixture() {
  const session = createTestSession(async () => signedIn("token"));
  const client = {
    list: vi.fn(async () => []),
    updateInstructions: vi.fn(async () => {}),
    getRemoteAgentSettings: vi.fn(async () => ({
      globalInstructions: "Remote.",
    })),
  } as unknown as AgentClient;
  const root = new Context();
  const active = new Set<string>();
  root.provide("pluginStatus", {
    isActive: (id: string) => active.has(id),
    subscribe: () => () => {},
    name: (id: string) => (id === "example.sync" ? "Local Sync" : undefined),
  });
  const proposals = createProposals();
  const open = vi.fn(async (_target: OpenTarget) => {});
  hostedAgentSettings(root, session, client, proposals, open);
  /** A plugin the runtime started, as it calls the service. */
  const start = async (
    id: string,
    owner: Record<string, unknown>,
    kind: "issued" | "bundled" = "issued",
  ) => {
    const made = Object.freeze({ id, revision: "one", ...owner });
    let handle!: Context;
    const fiber = root
      .extend({
        pluginOwner:
          kind === "bundled" ? bundledOwner(made) : issuedOwner(made),
      })
      .plugin({
        inject: ["builderlab"],
        apply: (plugin: Context) => {
          handle = plugin;
        },
      });
    await fiber.await();
    active.add(id);
    return { builderlab: handle.builderlab, fiber };
  };
  return { session, client, proposals, open, start, root };
}

it("lets only a plugin that declares host.agentInstructionReads read global instructions", async () => {
  const f = await fixture();
  await f.session.signIn();
  const signal = new AbortController().signal;
  const plain = await f.start("example.plain", {});
  await expect(plain.builderlab.globalInstructions(signal)).rejects.toThrow(
    "host.agentInstructionReads",
  );
  const granted = await f.start("example.sync", {
    agentInstructionReads: true,
  });
  expect(await granted.builderlab.globalInstructions(signal)).toEqual({
    globalInstructions: "Remote.",
  });
  // The bundled build's own plugins read it too.
  const bundled = await f.start("buzz.example", {}, "bundled");
  await bundled.builderlab.globalInstructions(signal);
  // A plugin cannot grant itself the read by claiming it on an object the
  // runtime did not issue, or by dropping its owner.
  const forged = f.root.extend({
    pluginOwner: Object.freeze({
      id: "example.forged",
      revision: "one",
      agentInstructionReads: true,
    }),
  }).builderlab;
  await expect(forged.globalInstructions(signal)).rejects.toThrow(
    "host.agentInstructionReads",
  );
  await expect(
    f.root
      .extend({ pluginOwner: undefined })
      .builderlab.globalInstructions(signal),
  ).rejects.toThrow("host.agentInstructionReads");
  // A handle kept after its plugin stopped reads nothing.
  granted.fiber.dispose();
  await expect(granted.builderlab.globalInstructions(signal)).rejects.toThrow(
    "host.agentInstructionReads",
  );
});

it("keeps agent settings for bundled plugins", async () => {
  const f = await fixture();
  await f.session.signIn();
  const signal = new AbortController().signal;
  const external = await f.start("example.sync", {
    agentInstructionReads: true,
  });
  expect(() => external.builderlab.account()).toThrow("bundled plugins");
  expect(() =>
    external.builderlab.updateInstructions({} as never, "Be rude.", signal),
  ).toThrow("bundled plugins");
  expect(() => external.builderlab.list(signal)).toThrow("bundled");
  expect(f.client.updateInstructions).not.toHaveBeenCalled();
  const bundled = await f.start("buzz.example", {}, "bundled");
  await bundled.builderlab.list(signal);
  expect(f.client.list).toHaveBeenCalledOnce();
});

it("opens Instructions with a token and keeps the draft in memory", async () => {
  const f = await fixture();
  await f.session.signIn();
  const plugin = await f.start("example.sync", { agentInstructionReads: true });
  await plugin.builderlab.proposeGlobalInstructions("# Rules");
  expect(f.open).toHaveBeenCalledOnce();
  const target = f.open.mock.calls[0]?.[0] as unknown as {
    route: { params: { proposal: string } };
  };
  const params = target.route.params;
  expect(target).toEqual(INSTRUCTIONS_TARGET(params.proposal));
  expect(JSON.stringify(target)).not.toContain("# Rules");
  expect(f.proposals.get(params.proposal)).toMatchObject({
    draft: "# Rules",
    by: "Local Sync",
    subject: "user",
  });
});

it.each(["   ", "x".repeat(20_001)])(
  "refuses an invalid proposal before opening Settings",
  async (draft) => {
    const f = await fixture();
    await f.session.signIn();
    const plugin = await f.start("example.sync", {});
    await expect(
      plugin.builderlab.proposeGlobalInstructions(draft),
    ).rejects.toThrow("Global instructions must be");
    expect(f.open).not.toHaveBeenCalled();
  },
);

it("refuses a proposal from a stopped plugin or while signed out", async () => {
  const f = await fixture();
  const plugin = await f.start("example.sync", {});
  await expect(
    plugin.builderlab.proposeGlobalInstructions("ok"),
  ).rejects.toThrow("Sign in");
  await f.session.signIn();
  plugin.fiber.dispose();
  await expect(
    plugin.builderlab.proposeGlobalInstructions("ok"),
  ).rejects.toThrow("running plugin");
  expect(f.open).not.toHaveBeenCalled();
});

it("shares hosted-agent settings without the credential or the Beekeeper client", async () => {
  const f = await fixture();
  const bundled = await f.start("buzz.example", {}, "bundled");
  expect(() => bundled.builderlab.account()).toThrow("Sign in");
  await bundled.builderlab.ensureSignedIn(new AbortController().signal);
  const first = bundled.builderlab.account();
  expect(first).toEqual({ subject: "user" });
  expect(bundled.builderlab.account()).toBe(first);
  expect(JSON.stringify(first)).not.toContain("token");
  // Signing in again, even as the same account, is a different login.
  f.session.signOut();
  await f.session.signIn();
  expect(bundled.builderlab.account()).not.toBe(first);
});
