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
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import type { FederatedIdentity } from "../../features/federated-identity/service";
import { ConnectionWarning, RETRY_NOW_COOLDOWN_MS } from "./ConnectionWarning";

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
    <ToastProvider>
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
      </div>
    </ToastProvider>,
  );
}
const icon = () => screen.queryByRole("button", { name: TITLE });
const delay = (ms = RECOVERY_NOTICE_DELAY_MS) =>
  act(() => vi.advanceTimersByTimeAsync(ms));
async function open() {
  fireEvent.click(screen.getByRole("button", { name: TITLE }));
  await delay(100);
  return screen.getByRole("dialog", { name: TITLE });
}

it("stays quiet for the notice delay, then shows the icon until recovery settles, and never a toast", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  alpha.set("failed");
  // A wake from sleep or a short outage stays silent for 30 seconds.
  expect(RECOVERY_NOTICE_DELAY_MS).toBe(30_000);
  await delay(RECOVERY_NOTICE_DELAY_MS - 1);
  expect(icon()).not.toBeInTheDocument();
  await delay(1);
  expect(icon()).toBeInTheDocument();
  // Sonner would mount a card on its next frame; the icon is the one report.
  await delay(100);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  alpha.set("settled");
  expect(icon()).not.toBeInTheDocument();
});

it("names the communities that are failing, and only those", async () => {
  const [alpha, beta, gamma] = ["Alpha", "Beta", "Gamma"].map(community) as [
    ReturnType<typeof community>,
    ReturnType<typeof community>,
    ReturnType<typeof community>,
  ];
  mount([alpha, beta, gamma]);
  alpha.set("failed");
  gamma.set("failed");
  await delay();
  const popover = await open();
  expect(popover).toHaveAccessibleDescription("Retrying automatically.");
  expect(
    within(popover)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Alpha", "Gamma"]);
  // One community recovers while the popover is open: the other stays named.
  alpha.set("settled");
  expect(
    within(popover)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Gamma"]);
});

it("Retry now retries the failing communities at once, and no other", async () => {
  const alpha = community("Alpha");
  const beta = community("Beta");
  mount([alpha, beta]);
  alpha.set("failed");
  await delay();
  alpha.retry.mockClear();
  const retryNow = within(await open()).getByRole("button", {
    name: "Retry now",
  });
  fireEvent.click(retryNow);
  expect(alpha.retry).toHaveBeenCalledOnce();
  expect(beta.retry).not.toHaveBeenCalled();
  // The read still fails: the icon stays while recovery keeps retrying.
  expect(icon()).toBeInTheDocument();
  // Each Retry now restarts the delay sequence, so repeated clicks or a held
  // key inside the cooldown send nothing more.
  alpha.retry.mockClear();
  fireEvent.click(retryNow);
  fireEvent.click(retryNow);
  expect(alpha.retry).not.toHaveBeenCalled();
  // Stop short of recovery's own next retry, one second after Retry now.
  await delay(900);
  fireEvent.click(retryNow);
  expect(alpha.retry).not.toHaveBeenCalled();
  await delay(RETRY_NOW_COOLDOWN_MS);
  alpha.retry.mockClear();
  fireEvent.click(retryNow);
  expect(alpha.retry).toHaveBeenCalledOnce();
});

it("says under a community what on this device holds up its saved sign-in, from that community's own sign-in server", async () => {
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
  alpha.set("failed");
  beta.set("failed");
  await delay();
  const rows = within(await open()).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent(/^Alpha$/);
  expect(rows[1]).toHaveTextContent(/^Beta.*credential permissions/);
});

it("announces the notice once, not on each retry or each further community", async () => {
  const alpha = community("Alpha");
  const beta = community("Beta");
  mount([alpha, beta]);
  const status = screen.getByRole("status");
  expect(status).toBeEmptyDOMElement();
  const announced: string[] = [];
  const observer = new MutationObserver(() => {
    announced.push(status.textContent ?? "");
  });
  observer.observe(status, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  alpha.set("failed");
  await delay();
  expect(announced).toEqual([`${TITLE}. Retrying automatically.`]);
  // Later retries, a manual retry and a second failing community say nothing.
  await delay(60_000);
  beta.set("failed");
  await delay();
  fireEvent.click(
    within(await open()).getByRole("button", { name: "Retry now" }),
  );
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
  alpha.set("failed");
  await delay();
  act(() => icon()?.focus());
  alpha.set("settled");
  expect(screen.getByRole("button", { name: "Next launcher" })).toHaveFocus();
});

it("hands focus on from the open popover, and leaves focus that already moved away", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  alpha.set("failed");
  await delay();
  const retry = within(await open()).getByRole("button", { name: "Retry now" });
  act(() => retry.focus());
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
