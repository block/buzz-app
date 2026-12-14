// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { LinkedSourceAccess } from "../conversation/contracts";
import type { RelaySession } from "../relay/session";
import { LinkedSourceNotice, type LinkedShares } from "./LinkedSourceNotice";

afterEach(cleanup);
const a = { pubkey: "a".repeat(64), name: "Ada" };
const b = { pubkey: "b".repeat(64), name: "Bo" };
const choices = { selectable: [a, b] };
const session = {
  agentChoices: {
    snapshot: () => choices,
    subscribe: () => () => {},
  },
} as unknown as RelaySession;
const source = { channelId: "doc-1", link: "buzz://channel/doc-1" };

function notice(access: (agent: string) => Promise<LinkedSourceAccess>) {
  const provider = {
    id: "doc",
    key: "buzz.docs/doc",
    pluginId: "buzz.docs",
    revision: "1",
    label: "this doc",
    matches: () => true,
    access: vi.fn((_s: unknown, _src: unknown, agent: string) => access(agent)),
    share: vi.fn(async () => {}),
  };
  const shares = createRef<LinkedShares | undefined>() as {
    current: LinkedShares | undefined;
  };
  const view = (addressed: (typeof a)[]) => (
    <StrictMode>
      <LinkedSourceNotice
        session={session}
        source={source}
        provider={provider}
        addressed={addressed}
        text={`${source.link} Summarize`}
        sending={false}
        shares={shares}
      />
    </StrictMode>
  );
  return { provider, shares, view };
}

it("keeps reading an agent still addressed when another one is dropped mid-read", async () => {
  let releaseA!: () => void;
  const heldA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const { view } = notice(async (agent) => {
    if (agent === a.pubkey) await heldA;
    return "grantable";
  });
  const { rerender } = render(view([a, b]));
  await screen.findByText(/Bo/);
  rerender(view([a]));
  await act(async () => releaseA());
  expect(
    await screen.findByRole("switch", { name: "Share with Ada when I send" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("switch", { name: "Share with Ada when I send" }),
  ).not.toBeChecked();
  expect(screen.queryByText(/Bo/)).toBeNull();
});

it("asks again when an unreadable check is retried, and shares only what's switched on", async () => {
  let fail = true;
  const { view, shares } = notice(async () => {
    if (fail) throw new Error("offline");
    return "grantable";
  });
  const user = userEvent.setup();
  render(view([a]));
  expect(await screen.findByText(/Couldn't check whether/)).toHaveTextContent(
    "Couldn't check whether Ada can open this doc.",
  );
  expect(screen.queryByRole("switch")).toBeNull();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  const toggle = await screen.findByRole("switch", {
    name: "Share with Ada when I send",
  });
  expect(shares.current?.agents).toEqual([]);
  await user.click(toggle);
  expect(shares.current?.agents).toEqual([a.pubkey]);
});
