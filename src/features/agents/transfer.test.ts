import { describe, expect, it, vi } from "vitest";
import {
  cleanableItems,
  needsReloadAfterReceive,
  resumableItems,
  sendAgents,
  type AgentTransfer,
  type AgentTransferControls,
  type AgentTransferHost,
  type AgentTransferState,
} from "./transfer";

const OWNER = "a".repeat(64);
const AGENT_A = "1".repeat(64);
const AGENT_B = "2".repeat(64);

function makeTransfer(overrides: Partial<AgentTransfer> = {}): AgentTransfer {
  return {
    transferId: "11111111-1111-4111-8111-111111111111",
    state: "READY",
    itemCount: 2,
    expiresAt: 1_800_000_000,
    direction: "outgoing",
    canReceive: false,
    canCancel: true,
    items: [
      { itemId: "item-a", pubkey: AGENT_A, name: "Alpha", installed: true },
      { itemId: "item-b", pubkey: AGENT_B, name: "Beta", installed: false },
    ],
    ...overrides,
  };
}

describe("transfer item eligibility", () => {
  it.each<[AgentTransferState, string[], string[]]>([
    ["UPLOADING", [], []],
    ["READY", [], []],
    ["CLAIMED", [], []],
    // CLAIM_EXPIRED requires confirming cancel first, never direct resume.
    ["CLAIM_EXPIRED", [], []],
    ["UNKNOWN", [], []],
    ["CANCELED", [AGENT_A, AGENT_B], []],
    ["EXPIRED", [AGENT_A, AGENT_B], []],
    ["COMPLETED", [AGENT_B], [AGENT_A]],
  ])(
    "state %s allows resuming %j and cleaning up %j",
    (state, expectedResume, expectedCleanup) => {
      const transfer = makeTransfer({ state });
      expect(resumableItems(transfer).map((item) => item.pubkey)).toEqual(
        expectedResume,
      );
      expect(cleanableItems(transfer).map((item) => item.pubkey)).toEqual(
        expectedCleanup,
      );
    },
  );

  it("never offers resume or cleanup for incoming transfers", () => {
    const incoming = makeTransfer({
      direction: "incoming",
      state: "COMPLETED",
      canReceive: false,
      canCancel: false,
    });
    expect(resumableItems(incoming)).toEqual([]);
    expect(cleanableItems(incoming)).toEqual([]);
  });

  it("requires reload after receive when an agent was installed, repaired, or needs relink", () => {
    expect(
      needsReloadAfterReceive([
        { pubkey: AGENT_A, name: "Alpha", status: "existing", message: "ok" },
        {
          pubkey: AGENT_B,
          name: "Beta",
          status: "blocked",
          message: "conflict",
        },
      ]),
    ).toBe(false);
    expect(
      needsReloadAfterReceive([
        { pubkey: AGENT_A, name: "Alpha", status: "repaired", message: "ok" },
      ]),
    ).toBe(true);
    expect(
      needsReloadAfterReceive([
        { pubkey: AGENT_A, name: "Alpha", status: "installed", message: "ok" },
      ]),
    ).toBe(true);
    expect(
      needsReloadAfterReceive([
        {
          pubkey: AGENT_A,
          name: "Alpha",
          status: "relink",
          message: "relink needed",
        },
      ]),
    ).toBe(true);
  });
});

describe("sendAgents lifecycle", () => {
  function makeHost(
    overrides: Partial<AgentTransferHost> = {},
  ): AgentTransferHost {
    return {
      list: vi.fn(async () => ({ available: true, transfers: [] })),
      send: vi.fn(async () => "22222222-2222-4222-8222-222222222222"),
      receive: vi.fn(async () => []),
      cancel: vi.fn(async () => {}),
      resume: vi.fn(async () => {}),
      cleanup: vi.fn(async () => {}),
      ...overrides,
    };
  }

  function makeControls(
    overrides: Partial<AgentTransferControls> = {},
  ): AgentTransferControls {
    return {
      owner: () => OWNER,
      localAgents: () => [
        {
          pubkey: AGENT_A,
          name: "Alpha",
          type: "example/local",
          relays: ["wss://community.example.org"],
          busy: false,
        },
        {
          pubkey: AGENT_B,
          name: "Beta",
          type: "example/local",
          relays: ["wss://community.example.org"],
          busy: true,
        },
      ],
      anyBusy: () => false,
      holdForTransfer: vi.fn(async () => async () => {}),
      refresh: vi.fn(async () => {}),
      subscribe: () => () => {},
      ...overrides,
    };
  }

  it("holds work, sends, refreshes while held, and releases on success", async () => {
    const order: string[] = [];
    const controls = makeControls({
      holdForTransfer: async () => {
        order.push("hold");
        return async () => {
          order.push("release");
        };
      },
      refresh: async () => {
        order.push("refresh");
      },
    });
    const host = makeHost({
      send: async ({ owner, pubkeys }) => {
        order.push(`send:${owner}:${pubkeys.join(",")}`);
        return "transfer-1";
      },
    });

    await expect(sendAgents(controls, host, [AGENT_A])).resolves.toBe(
      "transfer-1",
    );
    expect(order).toEqual([
      "hold",
      `send:${OWNER}:${AGENT_A}`,
      "refresh",
      "release",
    ]);
  });

  it("still refreshes before releasing when native send rejects", async () => {
    const order: string[] = [];
    const controls = makeControls({
      holdForTransfer: async () => {
        order.push("hold");
        return async () => {
          order.push("release");
        };
      },
      refresh: async () => {
        order.push("refresh");
      },
    });
    const host = makeHost({
      send: async () => {
        order.push("send");
        throw new Error("Transfer upload failed");
      },
    });

    await expect(sendAgents(controls, host, [AGENT_A])).rejects.toThrow(
      "Transfer upload failed",
    );
    expect(order).toEqual(["hold", "send", "refresh", "release"]);
  });

  it("rejects busy or unowned agents before acquiring the hold", async () => {
    const holdForTransfer = vi.fn(async () => async () => {});
    const controls = makeControls({ holdForTransfer });
    const host = makeHost();

    await expect(sendAgents(controls, host, [AGENT_B])).rejects.toThrow(
      /Beta.*current work/i,
    );
    await expect(sendAgents(controls, host, ["9".repeat(64)])).rejects.toThrow(
      /local agents you own/i,
    );
    expect(holdForTransfer).not.toHaveBeenCalled();
  });

  it("rejects when the transfer hold cannot be acquired", async () => {
    const controls = makeControls({
      holdForTransfer: async () => null,
    });
    const host = makeHost();

    await expect(sendAgents(controls, host, [AGENT_A])).rejects.toThrow(
      /current work/i,
    );
    expect(host.send).not.toHaveBeenCalled();
  });
});
