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
import {
  ConnectionWarning,
  RECOVERY_TOAST_QUIET_MS,
} from "./ConnectionWarning";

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
const toast = () => screen.queryByRole("dialog", { name: TITLE, hidden: true });
/** Fails the community past the quiet delay, then dismisses the toast. */
async function failToIcon(first: ReturnType<typeof community>) {
  first.set("failed");
  await delay();
  await delay(100);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
  await delay(1000);
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: TITLE }));
  await delay(100);
  return screen.getByRole("dialog", { name: TITLE });
}

it("stays quiet for the notice delay, shows a toast, and leaves the icon once the toast is dismissed", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  alpha.set("failed");
  // A wake from sleep or a short outage stays silent for 30 seconds.
  expect(RECOVERY_NOTICE_DELAY_MS).toBe(30_000);
  await delay(RECOVERY_NOTICE_DELAY_MS - 1);
  expect(toast()).not.toBeInTheDocument();
  expect(icon()).not.toBeInTheDocument();
  await delay(1);
  await delay(100);
  expect(toast()).toHaveTextContent(`${TITLE}Retrying automatically.`);
  expect(icon()).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
  await delay(1000);
  expect(toast()).not.toBeInTheDocument();
  expect(icon()).toBeInTheDocument();
  alpha.set("settled");
  expect(icon()).not.toBeInTheDocument();
});

it("shows the icon alone when trouble returns soon after a toast, and a toast again later", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  alpha.set("failed");
  await delay();
  await delay(100);
  expect(toast()).toBeInTheDocument();
  // The quiet window runs from the end of the trouble.
  alpha.set("settled");
  await delay(1000);
  expect(toast()).not.toBeInTheDocument();
  await delay(RECOVERY_TOAST_QUIET_MS - RECOVERY_NOTICE_DELAY_MS - 2000);
  alpha.set("failed");
  await delay();
  await delay(100);
  expect(icon()).toBeInTheDocument();
  expect(toast()).not.toBeInTheDocument();
  alpha.set("settled");
  await delay(RECOVERY_TOAST_QUIET_MS);
  alpha.set("failed");
  await delay();
  await delay(100);
  expect(toast()).toBeInTheDocument();
  expect(icon()).not.toBeInTheDocument();
});

it("keeps to the icon after a dismissed toast, however long that trouble lasted, and through repeats", async () => {
  const alpha = community("Alpha");
  mount([alpha]);
  await failToIcon(alpha);
  await delay(RECOVERY_TOAST_QUIET_MS + 60_000);
  // Each repeat inside the window restarts it.
  for (let repeat = 0; repeat < 3; repeat++) {
    alpha.set("settled");
    await delay(RECOVERY_TOAST_QUIET_MS - RECOVERY_NOTICE_DELAY_MS - 2000);
    alpha.set("failed");
    await delay();
    await delay(100);
    expect(icon()).toBeInTheDocument();
    expect(toast()).not.toBeInTheDocument();
  }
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

it("says what on this device holds up a saved sign-in, in the toast and under that community, from the community's own sign-in server", async () => {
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
  await delay();
  await delay(100);
  const detail = /credential permissions.* Retrying automatically\.$/;
  expect(toast()).toHaveTextContent(detail);
  // A community listed first that has nothing to say does not hide it.
  alpha.set("failed");
  await delay();
  await delay(100);
  expect(toast()).toHaveTextContent(detail);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
  await delay(1000);
  const rows = within(await open()).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent(/^Alpha$/);
  expect(rows[1]).toHaveTextContent(/^Beta.*credential permissions/);
});

it("leaves the announcement to the toast, and announces icon-only trouble once", async () => {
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
  alpha.set("settled");
  expect(announced).toEqual([]);
  alpha.set("failed");
  await delay();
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
