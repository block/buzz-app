// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Membership } from "../../features/communities/service";
import {
  createRecovery,
  RECOVERY_NOTICE_DELAY_MS,
  type RecoverySource,
  type RecoveryStatus,
} from "../../features/relay/recovery";
import type { HeldRecovery } from "../../features/relay/RecoveryNotice";
import { federatedFixture } from "../../features/federated-identity/testing";
import type { FederatedIdentity } from "../../features/federated-identity/service";
import { ConnectionWarning } from "./ConnectionWarning";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const TITLE = "Buzz is having trouble connecting";

/** One community's session with a single background read to fail. */
function community(name: string) {
  let status: RecoveryStatus = "settled";
  const listeners = new Set<() => void>();
  const retry = vi.fn();
  const source: RecoverySource = {
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry,
  };
  const recovery = createRecovery([source]);
  const id = `wss://${name.toLowerCase()}.example`;
  const held: HeldRecovery = {
    subscribe: () => () => {},
    connected: () => ({ origin: id, recovery }),
  };
  return {
    membership: { id, name } satisfies Membership,
    held,
    retry,
    set: (next: RecoveryStatus) =>
      act(() => {
        status = next;
        for (const listener of [...listeners]) listener();
      }),
  };
}

function mount(
  held: ReturnType<typeof community>[],
  identity?: FederatedIdentity,
) {
  const recoveries = new Map(held.map((c) => [c.membership.id, c.held]));
  const client = { memberships: held.map((c) => c.membership) };
  render(
    <div>
      <ConnectionWarning
        sessions={{ recoveries: () => recoveries, subscribe: () => () => {} }}
        communities={{
          snapshot: () => client as never,
          subscribe: () => () => {},
        }}
        identity={identity}
      />
      <button type="button">Next launcher</button>
    </div>,
  );
}
const icon = () => screen.queryByRole("button", { name: TITLE });
const delay = (ms = RECOVERY_NOTICE_DELAY_MS) =>
  act(() => vi.advanceTimersByTimeAsync(ms));
/** Fails the community past the quiet delay. */
async function failToIcon(first: ReturnType<typeof community>) {
  first.set("failed");
  await delay();
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: TITLE }));
  await delay(100);
  return screen.getByRole("dialog", { name: TITLE });
}

it("stays quiet for the notice delay, then shows the icon until recovery", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  alpha.set("failed");
  // A wake from sleep or a short outage stays silent for 30 seconds.
  expect(RECOVERY_NOTICE_DELAY_MS).toBe(30_000);
  await delay(RECOVERY_NOTICE_DELAY_MS - 1);
  expect(icon()).not.toBeInTheDocument();
  await delay(1);
  expect(icon()).toBeInTheDocument();
  alpha.set("settled");
  expect(icon()).not.toBeInTheDocument();
});

it("names the communities that are failing, and only those, with nothing to press", async () => {
  const [alpha, beta, gamma] = ["Alpha", "Beta", "Gamma"].map(community) as [
    ReturnType<typeof community>,
    ReturnType<typeof community>,
    ReturnType<typeof community>,
  ];
  mount([alpha, beta, gamma]);
  gamma.set("failed");
  await failToIcon(alpha);
  const popover = await open();
  expect(popover).toHaveAccessibleDescription("Retrying automatically.");
  expect(
    within(popover)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Alpha", "Gamma"]);
  // Recovery retries on its own.
  expect(within(popover).queryByRole("button")).not.toBeInTheDocument();
  // One community recovers while the popover is open: the other stays named.
  alpha.set("settled");
  expect(
    within(popover)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Gamma"]);
});

it("says what on this device holds up a saved sign-in under that community, from the community's own sign-in server", async () => {
  const alpha = community("Alpha");
  const beta = community("Beta");
  const [alphaServer, betaServer] = [federatedFixture(), federatedFixture()];
  betaServer.publish({
    status: "unavailable",
    failure: "storage-unavailable",
  });
  const forCommunity = vi.fn((relay: string) =>
    relay === beta.membership.id ? betaServer.service : alphaServer.service,
  );
  mount([alpha, beta], { ...alphaServer.service, forCommunity });
  beta.set("failed");
  await failToIcon(alpha);
  const rows = within(await open()).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent(/^Alpha$/);
  expect(rows[1]).toHaveTextContent(/^Beta.*credential permissions/);
});

it("announces the trouble once, not on every retry or community", async () => {
  const alpha = community("Alpha");
  const beta = community("Beta");
  mount([alpha, beta]);
  const status = screen.getByRole("status");
  const announced: string[] = [];
  const observer = new MutationObserver(() => {
    announced.push(status.textContent ?? "");
  });
  observer.observe(status, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  await failToIcon(alpha);
  expect(announced).toEqual([`${TITLE}. Retrying automatically.`]);
  // Later retries and a second failing community say nothing.
  await delay(60_000);
  beta.set("failed");
  await delay(60_000);
  expect(announced).toHaveLength(1);
  alpha.set("settled");
  beta.set("settled");
  await delay(0);
  expect(status).toBeEmptyDOMElement();
  observer.disconnect();
});

it("hands focus to the next top bar control when recovery removes the focused icon", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  await failToIcon(alpha);
  act(() => icon()?.focus());
  alpha.set("settled");
  expect(screen.getByRole("button", { name: "Next launcher" })).toHaveFocus();
});

it("hands focus on from the open popover, and leaves focus that already moved away", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  await failToIcon(alpha);
  const popover = await open();
  expect(popover).toContainElement(document.activeElement as HTMLElement);
  alpha.set("settled");
  await delay(0);
  const next = screen.getByRole("button", { name: "Next launcher" });
  expect(next).toHaveFocus();
  // Focus elsewhere on the page is not pulled into the top bar.
  act(() => next.blur());
  alpha.set("failed");
  await delay();
  alpha.set("settled");
  expect(document.body).toHaveFocus();
});
