// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  Agent,
  Agents,
  AgentsSnapshot,
  RegisteredAgentType,
  SessionUsage,
} from "../../features/agents/service";
import { purgeUsageCache } from "../../features/agents/session-usage";
import { relayOrigin } from "../../features/communities/destination";
import { relayPartition } from "../../features/relay/partition";
import { UsagePage } from "./UsagePage";

/** The usage database's entries, which outlive the page as on disk. */
const rows = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../features/relay/cache-idb", () => ({
  createCacheDatabase: () => ({
    transact: async (
      _mode: string,
      _store: string,
      body: (
        tx: unknown,
        done: (value: unknown) => void,
        then: (range: unknown, next: (cursor: unknown) => void) => void,
      ) => void,
    ) => {
      type Entry = { scope: string; harness: string; key: string };
      let result: unknown;
      const within =
        ([scope, harness, prefix]: string[]) =>
        (id: string) => {
          const [at, by, key] = JSON.parse(id) as [string, string, string];
          return (
            at === scope &&
            (harness === undefined ||
              (by === harness && key.startsWith(prefix ?? "")))
          );
        };
      const store = {
        put: (entry: Entry) =>
          rows.set(
            JSON.stringify([entry.scope, entry.harness, entry.key]),
            structuredClone(entry),
          ),
        delete: (range: string[]) => {
          for (const id of [...rows.keys()].filter(within(range)))
            rows.delete(id);
        },
        openCursor: (range: string[]) =>
          [...rows.keys()].filter(within(range)).map((id) => rows.get(id)),
      };
      body(
        { objectStore: () => store },
        (value) => {
          result = value;
        },
        (found, next) => {
          const values = [...(found as unknown[])];
          const step = () => {
            const value = values.shift();
            next(value ? { value, continue: step } : null);
          };
          step();
        },
      );
      return result;
    },
  }),
}));
vi.stubGlobal("indexedDB", {});
vi.stubGlobal("IDBKeyRange", { bound: (lower: string[]) => lower });
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const agent = (name: string, owner = "f".repeat(64)): Agent =>
  ({
    key: name.padEnd(64, "0"),
    pubkey: name.padEnd(64, "0"),
    name,
    type: "buzz.claude-code/claude",
    owner,
    relay: "wss://relay.example.com",
    place: "here",
    config: {},
  }) as unknown as Agent;
/** A session of `input` tokens at $4 a million, now. */
const session = (id: string, input: number): SessionUsage => {
  const at = new Date().setMinutes(0, 0, 0);
  return {
    id,
    revision: `${id}:${input}`,
    gaps: [],
    title: `Session ${id}`,
    channelId: "chan",
    startedAt: at,
    lastAt: at,
    observations: [
      {
        at,
        model: "claude-opus-5-5",
        tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  };
};
function host(agents: Agent[], usage: RegisteredAgentType["usage"]) {
  const snapshot = { status: "ready", agents } as unknown as AgentsSnapshot;
  const types = [
    { key: "buzz.claude-code/claude", title: "Claude", usage },
  ] as unknown as RegisteredAgentType[];
  return {
    snapshot: () => snapshot,
    types: () => types,
    subscribe: () => () => {},
    conversationReads: () => ({ ownerReadable: () => true }),
  } as unknown as Agents;
}
/** The scope the usage cache is kept in for `agent`'s community and viewer. */
const scopeOf = ({ relay, owner }: Agent) =>
  relayPartition(relayOrigin(relay), owner);
// Forgets saves not yet written too, which would land in the next test.
afterEach(async () => {
  cleanup();
  await purgeUsageCache(scopeOf(agent("Pixel")));
  rows.clear();
});
const hero = () => screen.findByRole("region", { name: "Estimated cost" });
const never = () => new Promise<never>(() => {});
/** Shows Usage until Pixel's $3 is saved, then closes it. Without a view
 * scope nothing stays in memory, so the next page starts as after a restart. */
async function visit() {
  const page = render(
    <UsagePage
      agents={host([agent("Pixel")], async () => [session("a", 750_000)])}
      open={vi.fn()}
    />,
  );
  await hero();
  await vi.waitFor(() => expect(rows.size).toBe(1));
  page.unmount();
}

it("shows the saved results while it reads again, then the new ones", async () => {
  await visit();
  // Sessions' requests are too large to keep.
  expect(JSON.stringify([...rows.values()])).not.toContain("observations");
  let finish: (sessions: SessionUsage[]) => void = () => {};
  render(
    <UsagePage
      agents={host(
        [agent("Pixel")],
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )}
      open={vi.fn()}
    />,
  );
  expect(within(await hero()).getByText("$3.00")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toMatch(
    /Updating… Showing results saved .*0 of 1 agents read/,
  );
  expect(screen.getByText("Session a")).toBeTruthy();
  finish([session("a", 750_000), session("b", 250_000)]);
  await vi.waitFor(async () =>
    expect(within(await hero()).getByText("$4.00")).toBeTruthy(),
  );
  expect(screen.queryByText(/results saved/)).toBeNull();
});

it("keeps showing the saved results when nothing can be read", async () => {
  await visit();
  render(
    <UsagePage
      agents={host([agent("Pixel")], () => Promise.reject(new Error("gone")))}
      open={vi.fn()}
    />,
  );
  await screen.findByRole("button", { name: "Try again" }, { timeout: 2000 });
  expect(within(await hero()).getByText("$3.00")).toBeTruthy();
  expect(screen.getByText(/results saved/)).toBeTruthy();
});

it("shows nothing saved to another viewer, or once the cache is cleared", async () => {
  await visit();
  const other = render(
    <UsagePage
      agents={host([agent("Pixel", "e".repeat(64))], never)}
      open={vi.fn()}
    />,
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("region", { name: "Estimated cost" })).toBeNull();
  other.unmount();
  await purgeUsageCache(scopeOf(agent("Pixel")));
  render(<UsagePage agents={host([agent("Pixel")], never)} open={vi.fn()} />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("region", { name: "Estimated cost" })).toBeNull();
});
