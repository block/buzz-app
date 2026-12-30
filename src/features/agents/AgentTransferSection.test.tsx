// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import { AgentTransferSection } from "./AgentTransferSection";
import type {
  AgentTransfer,
  AgentTransferControls,
  AgentTransferHost,
  AgentTransferResult,
  TransferableAgent,
} from "./transfer";

const OWNER = "a".repeat(64);
const AGENT_A = "1".repeat(64);
const AGENT_B = "2".repeat(64);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createControls(
  agents: readonly TransferableAgent[],
  overrides: Partial<AgentTransferControls> = {},
): AgentTransferControls {
  return {
    owner: () => OWNER,
    localAgents: () => agents,
    anyBusy: () => false,
    holdForTransfer: vi.fn(async () => async () => {}),
    refresh: vi.fn(async () => {}),
    subscribe: () => () => {},
    ...overrides,
  };
}

function createHost(
  transfers: readonly AgentTransfer[],
  overrides: Partial<AgentTransferHost> = {},
): AgentTransferHost {
  return {
    list: vi.fn(async () => ({ available: true, transfers })),
    send: vi.fn(async () => "transfer-sent"),
    receive: vi.fn(async () => []),
    cancel: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    cleanup: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("AgentTransferSection", () => {
  it("stays hidden when the transfer backend reports unavailable", async () => {
    const controls = createControls([]);
    const host = createHost([], {
      list: vi.fn(async () => ({ available: false, transfers: [] })),
    });
    render(
      <AgentTransferSection controls={controls} host={host} reload={vi.fn()} />,
      { wrapper: ToastProvider },
    );

    await waitFor(() =>
      expect(host.list).toHaveBeenCalledWith({ owner: OWNER }),
    );
    expect(screen.queryByText("Move agents")).not.toBeInTheDocument();
  });

  it("lets the owner send idle local agents while keeping busy agents disabled", async () => {
    const user = userEvent.setup();
    const controls = createControls([
      {
        pubkey: AGENT_A,
        name: "Alpha",
        type: "example/local",
        relays: ["wss://one.example.org", "wss://two.example.org"],
        busy: false,
      },
      {
        pubkey: AGENT_B,
        name: "Beta",
        type: "example/local",
        relays: ["wss://one.example.org"],
        busy: true,
      },
    ]);
    const host = createHost([]);

    render(
      <AgentTransferSection controls={controls} host={host} reload={vi.fn()} />,
      { wrapper: ToastProvider },
    );

    await user.click(
      await screen.findByRole("button", { name: "Send agents…" }),
    );
    expect(screen.getByText(/2 communities/)).toBeVisible();
    const beta = screen.getByRole("checkbox", { name: /Beta/ });
    expect(beta).toHaveAttribute("aria-disabled", "true");
    await user.click(beta);
    expect(beta).toHaveAttribute("aria-checked", "false");

    await user.click(screen.getByRole("button", { name: "Pause and send" }));
    await waitFor(() =>
      expect(host.send).toHaveBeenCalledWith({
        owner: OWNER,
        pubkeys: [AGENT_A],
      }),
    );
    expect(controls.refresh).toHaveBeenCalled();
  });

  it("requires confirmation to receive, reports per-agent outcomes, and reloads when state changed", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    const incoming: AgentTransfer = {
      transferId: "incoming-1",
      state: "READY",
      itemCount: 2,
      expiresAt: 1_800_000_000,
      direction: "incoming",
      canReceive: true,
      canCancel: false,
      items: [],
    };
    const results: AgentTransferResult[] = [
      {
        pubkey: AGENT_A,
        name: "Alpha",
        status: "installed",
        message: "Installed in 2 communities.",
      },
      {
        pubkey: AGENT_B,
        name: "Beta",
        status: "relink",
        message: "Sign in again to finish organization enrollment.",
      },
    ];
    const controls = createControls([]);
    const host = createHost([incoming], {
      receive: vi.fn(async () => results),
    });

    render(
      <AgentTransferSection controls={controls} host={host} reload={reload} />,
      { wrapper: ToastProvider },
    );

    await user.click(await screen.findByRole("button", { name: "Receive…" }));
    expect(host.receive).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { name: "Receive agents on this computer?" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Receive agents" }));
    await waitFor(() =>
      expect(host.receive).toHaveBeenCalledWith({
        owner: OWNER,
        transferId: "incoming-1",
      }),
    );
    expect(await screen.findByText("Installed")).toBeVisible();
    expect(screen.getByText("Needs relink")).toBeVisible();
    expect(controls.refresh).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Reload Buzz" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("gates CLAIM_EXPIRED to cancel-and-reload rather than direct resume", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    const claimExpired: AgentTransfer = {
      transferId: "outgoing-expired-claim",
      state: "CLAIM_EXPIRED",
      itemCount: 1,
      expiresAt: 1_800_000_000,
      direction: "outgoing",
      canReceive: false,
      canCancel: true,
      items: [
        { itemId: "i1", pubkey: AGENT_A, name: "Alpha", installed: false },
      ],
    };
    const controls = createControls([]);
    const host = createHost([claimExpired]);

    render(
      <AgentTransferSection controls={controls} host={host} reload={reload} />,
      { wrapper: ToastProvider },
    );

    expect(await screen.findByText("Claim expired")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Resume here" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove from this computer" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel transfer" }));
    const confirmCancel = screen
      .getAllByRole("button", { name: "Cancel transfer" })
      .at(-1);
    expect(confirmCancel).toBeDefined();
    if (confirmCancel) await user.click(confirmCancel);
    await waitFor(() =>
      expect(host.cancel).toHaveBeenCalledWith({
        owner: OWNER,
        transferId: "outgoing-expired-claim",
      }),
    );
    expect(controls.refresh).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offers resume for uninstalled items and local-only cleanup with warning for installed items on COMPLETED transfers", async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    const completed: AgentTransfer = {
      transferId: "outgoing-done",
      state: "COMPLETED",
      itemCount: 2,
      expiresAt: 1_800_000_000,
      direction: "outgoing",
      canReceive: false,
      canCancel: false,
      items: [
        { itemId: "i1", pubkey: AGENT_A, name: "Alpha", installed: true },
        { itemId: "i2", pubkey: AGENT_B, name: "Beta", installed: false },
      ],
    };
    const controls = createControls([]);
    const host = createHost([completed]);

    render(
      <AgentTransferSection controls={controls} host={host} reload={reload} />,
      { wrapper: ToastProvider },
    );

    await user.click(
      await screen.findByRole("button", { name: "Remove from this computer" }),
    );
    expect(
      screen.getByText(
        /local key, local sign-in grant, and agent-specific environment variables/i,
      ),
    ).toBeVisible();

    const confirmCleanup = screen
      .getAllByRole("button", { name: "Remove from this computer" })
      .at(-1);
    expect(confirmCleanup).toBeDefined();
    if (confirmCleanup) await user.click(confirmCleanup);
    await waitFor(() =>
      expect(host.cleanup).toHaveBeenCalledWith({
        owner: OWNER,
        transferId: "outgoing-done",
        pubkeys: [AGENT_A],
      }),
    );
    expect(reload).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Resume here" }));
    const confirmResume = screen
      .getAllByRole("button", { name: "Resume here" })
      .at(-1);
    expect(confirmResume).toBeDefined();
    if (confirmResume) await user.click(confirmResume);
    await waitFor(() =>
      expect(host.resume).toHaveBeenCalledWith({
        owner: OWNER,
        transferId: "outgoing-done",
        pubkeys: [AGENT_B],
      }),
    );
    expect(controls.refresh).toHaveBeenCalledTimes(1); // cleanup only, not resume
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
