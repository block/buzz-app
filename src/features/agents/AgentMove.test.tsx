import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AgentElsewhere, AgentKeysNotice, runsOn } from "./AgentMove";
import type { AgentMoves, AgentRecordSummary, MoveCheck } from "./agent-moves";
import type { Agent } from "./service";

const echo = { pubkey: "c".repeat(64), name: "Echo" } as Agent;
const checked: MoveCheck = {
  revision: "r1",
  computer: "Laptop",
  attentionStays: false,
};
function setup(
  patch: Partial<AgentRecordSummary> = {},
  check: MoveCheck = checked,
) {
  const moves = {
    record: (): AgentRecordSummary => ({
      pubkey: echo.pubkey,
      revision: "r1",
      state: "elsewhere",
      computer: "Laptop",
      ready: true,
      kept: false,
      ...patch,
    }),
    check: vi.fn<AgentMoves["check"]>(async () => check),
    moveHere: vi.fn<AgentMoves["moveHere"]>(async () => "here"),
    forget: vi.fn<AgentMoves["forget"]>(async () => {}),
  } satisfies AgentMoves;
  return { moves, user: userEvent.setup() };
}
const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Move here" }));
  return screen.getByRole("dialog", { name: "Move Echo to this computer?" });
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("moves the version it showed, and shows what changed before offering it again", async () => {
  const { moves, user } = setup();
  moves.moveHere.mockResolvedValueOnce("changed");
  render(<AgentElsewhere moves={moves} agent={echo} />);
  const dialog = await open(user);
  expect(within(dialog).getByText(/API keys/)).toBeVisible();
  expect(within(dialog).queryByText(/watches/)).not.toBeInTheDocument();
  moves.check.mockResolvedValueOnce({
    revision: "r2",
    computer: "Desktop",
    attentionStays: true,
  });
  await user.click(within(dialog).getByRole("button", { name: "Move here" }));
  expect(await within(dialog).findByText(/wasn't moved/)).toBeVisible();
  expect(within(dialog).getByText(/only on Desktop/)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Move here" }));
  expect(moves.moveHere.mock.calls.map(([, revision]) => revision)).toEqual([
    "r1",
    "r2",
  ]);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("says why an agent can't move, and can't move it", async () => {
  const { moves, user } = setup(
    {},
    { ...checked, blocked: "Open Buzz on Laptop once." },
  );
  render(<AgentElsewhere moves={moves} agent={echo} />);
  const dialog = await open(user);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Open Buzz on Laptop once.",
  );
  expect(
    within(dialog).getByRole("button", { name: "Move here" }),
  ).toBeDisabled();
});

it("offers to delete the key only where one was kept", async () => {
  const { moves, user } = setup({ kept: true });
  const { rerender } = render(<AgentElsewhere moves={moves} agent={echo} />);
  await user.click(
    screen.getByRole("button", { name: "Remove from this device" }),
  );
  await user.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Remove",
    }),
  );
  expect(moves.forget).toHaveBeenCalledExactlyOnceWith(echo.pubkey);
  rerender(<AgentElsewhere moves={setup().moves} agent={echo} />);
  expect(
    screen.queryByRole("button", { name: "Remove from this device" }),
  ).not.toBeInTheDocument();
});

it("says once that keys are on the relay, and only when one is", async () => {
  const { moves, user } = setup({ state: "here" });
  const notice = (known = moves) => (
    <AgentKeysNotice moves={known} agents={[echo]} viewer="me" />
  );
  const { unmount, rerender } = render(notice(setup().moves));
  expect(screen.queryByText(/encrypted/)).not.toBeInTheDocument();
  rerender(notice());
  await user.click(screen.getByRole("button", { name: "Got it" }));
  expect(screen.queryByText(/encrypted/)).not.toBeInTheDocument();
  unmount();
  render(notice());
  expect(screen.queryByText(/encrypted/)).not.toBeInTheDocument();
});

it("names the computer an agent runs on", () => {
  expect(runsOn(setup(), echo)).toBe("Runs on Laptop");
  expect(runsOn(setup({ state: "here" }), echo)).toBe(
    "Not set up on this computer",
  );
  expect(runsOn(setup({ state: "unreadable" }), echo)).toBeUndefined();
  expect(runsOn({}, echo)).toBeUndefined();
});
