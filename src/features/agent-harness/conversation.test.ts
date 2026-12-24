import { expect, it, vi } from "vitest";
import type { AgentReads } from "../agents/reads";
import { type EventData, eventDto, type ReadFilter } from "../relay/events";
import { matchesEvent } from "../relay/projection";
import { keypair, message, ownedProfile, signed } from "../relay/testing";
import { readConversation } from "./conversation";

const owner = keypair();
const agent = keypair();
const stranger = keypair();
const profile = eventDto(await ownedProfile(agent, owner));
const change = (
  by: typeof owner,
  kind: number,
  target: EventData,
  content = "",
) =>
  signed(by, {
    kind,
    content,
    created_at: 50,
    tags: [
      ["h", "c"],
      ["e", target.id],
    ],
  });
const conversation = (
  read: (filters: readonly ReadFilter[]) => Promise<readonly EventData[]>,
) =>
  readConversation(
    {
      read,
      profiles: async () => {},
      profile: (pubkey: string) =>
        pubkey === agent.pubkey ? profile : undefined,
      authorNames: () => undefined,
      workflowAuthority: () => undefined,
    } as unknown as AgentReads,
    {
      label: "Test",
      event: message(owner, "c", "Now", 100),
      channelId: "c",
      channel: { dm: true },
      topLevel: false,
      unseen: (earlier) => earlier,
    },
  );

it("shows messages as they were edited, and leaves out deleted ones", async () => {
  const typo = message(owner, "c", "Deploy to prod", 10);
  const answer = message(agent, "c", "Long answer", 11);
  const gone = message(owner, "c", "Never mind", 12);
  const kept = message(owner, "c", "Keep this", 13);
  const relay = [
    typo,
    answer,
    gone,
    kept,
    change(owner, 40003, typo, "Deploy to staging"),
    // An owner may edit their agent's message; no one else may edit theirs.
    change(owner, 40003, answer, "Short answer"),
    change(stranger, 40003, kept, "Forged"),
    change(stranger, 5, kept),
    change(owner, 5, gone),
  ];
  const { context, total } = await conversation(async (filters) =>
    relay.filter((event) => filters.some((f) => matchesEvent(event, f))),
  );
  expect(context.map(({ content }) => content)).toEqual([
    "Deploy to staging",
    "Short answer",
    "Keep this",
  ]);
  expect(total).toBe(4);
});

it("shows no conversation rather than text that may have been replaced", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { context, total } = await conversation(async ([filter]) => {
    if (filter?.kinds?.includes(40003)) throw new Error("Timed out");
    return [message(owner, "c", "Maybe stale", 10)];
  });
  expect(context).toEqual([]);
  expect(total).toBe(1);
});
