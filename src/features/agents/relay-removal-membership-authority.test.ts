import { afterEach, expect, it, vi } from "vitest";
import type { EventTemplate } from "nostr-tools";
import type { RelayEvent } from "../relay/events";
import { matchesEvent } from "../relay/projection";
import { createRelaySession } from "../relay/session";
import { keypair, metadata, signed } from "../relay/testing";
import { removeAgentFromChannels } from "./relay-removal";

// Under NIP-MA a channel's membership authority signs its roster, so the
// relay's own lists neither enumerate the agent's channels nor confirm that it
// left. Delete archives the agent only after removal is confirmed.
const viewer = keypair(),
  relay = keypair(),
  authority = keypair(),
  agent = keypair();
const id = "77777777-7777-4777-8777-777777777777";
const owners: ReturnType<typeof createRelaySession>[] = [];
afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose();
});

const channel = () =>
  metadata(relay, id, "decided", 1_700_000_050, [
    ["private"],
    ["t", "stream"],
    ["membership_authority", authority.pubkey],
  ]);
const authorityRoster = (members: readonly string[], created_at: number) =>
  signed(authority, {
    kind: 39002,
    content: "",
    created_at,
    tags: [
      ["d", id],
      ["t", "stream"],
      ["P", authority.pubkey],
      ["p", authority.pubkey, "", "owner"],
      ...members.map((key) => ["p", key, "", "member"]),
    ],
  });

async function open(served: () => RelayEvent[], list: boolean) {
  const sign = vi.fn(async (template: EventTemplate) =>
    signed(viewer, template),
  );
  const publish = vi.fn(async () => {});
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      membershipAuthority: true,
      media: () => undefined,
      writer: { sign, publish },
      query: async (filters) =>
        served().filter((event) =>
          filters.some(
            (filter) =>
              matchesEvent(event, filter) &&
              // Only the viewer's own channels are in its scans.
              (list || !filter["#p"]?.includes(viewer.pubkey)),
          ),
        ),
    },
    { outboxStorage: { load: () => [], save() {} } },
  );
  owners.push(owner);
  owner.session.channels.refreshList?.();
  await vi.waitFor(() =>
    expect(owner.session.channels.list().status).toBe("ready"),
  );
  await owner.session.outbox?.ready();
  return { ...owner, sign, publish };
}

it("won't call the agent removed while an authority's list in a channel the owner has not loaded still names it", async () => {
  const held = [channel(), authorityRoster([agent.pubkey], 1_700_000_100)];
  const h = await open(() => held, false);
  expect(h.session.channels.list().channels).toEqual([]);
  await expect(
    removeAgentFromChannels(
      h.session,
      agent.pubkey,
      new AbortController().signal,
    ),
  ).rejects.toThrow(/confirm/);
});

it("reports removal unconfirmed when the channel's authority can't be settled", async () => {
  // The list names the agent, but no metadata says who signs the channel's lists.
  const held = [authorityRoster([agent.pubkey], 1_700_000_100)];
  const h = await open(() => held, false);
  await expect(
    removeAgentFromChannels(
      h.session,
      agent.pubkey,
      new AbortController().signal,
    ),
  ).rejects.toThrow(/unconfirmed/);
  expect(h.publish).not.toHaveBeenCalled();
});

it("keeps a removal receipt for an authority channel until the authority's own list omits the agent", async () => {
  // The relay's old list omits the agent; the authority's current one names it.
  const old = signed(relay, {
    kind: 39002,
    content: "",
    created_at: 1_700_000_010,
    tags: [
      ["d", id],
      ["p", viewer.pubkey, "", "member"],
    ],
  });
  let members = [viewer.pubkey, agent.pubkey];
  const h = await open(
    () => [channel(), old, authorityRoster(members, 1_700_000_100)],
    true,
  );
  expect(h.session.channels.list().channels).toHaveLength(1);
  await expect(
    removeAgentFromChannels(
      h.session,
      agent.pubkey,
      new AbortController().signal,
    ),
  ).rejects.toThrow(/did not confirm/);
  expect(h.session.outbox?.snapshot()).not.toHaveLength(0);
  // Once the authority drops the agent, the same removal is confirmed.
  members = [viewer.pubkey];
  const next = authorityRoster(members, 1_700_000_200);
  const again = await open(() => [channel(), old, next], true);
  await expect(
    removeAgentFromChannels(
      again.session,
      agent.pubkey,
      new AbortController().signal,
    ),
  ).resolves.toBeUndefined();
});
