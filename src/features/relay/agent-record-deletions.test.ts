import { expect, it } from "vitest";
import type { EventData } from "./events";
import { agentRecordDeletions } from "./session";

const viewer = "a".repeat(64);
const agent = "b".repeat(64);
const deletion = (patch: Partial<EventData> = {}) =>
  ({
    id: "d",
    pubkey: viewer,
    kind: 5,
    created_at: 300,
    content: "",
    tags: [
      ["a", `30177:${viewer}:${agent}`],
      ["k", "30177"],
    ],
    ...patch,
  }) as EventData;

it("reads only the viewer's deletions of their own agent records, by their first a tag", () => {
  expect(agentRecordDeletions([deletion()], viewer)).toEqual([
    { agent, deletedAt: 300 },
  ]);
  // Deletions from before the k tag count too.
  expect(
    agentRecordDeletions(
      [deletion({ tags: [["a", `30177:${viewer}:${agent}`]] })],
      viewer,
    ),
  ).toHaveLength(1);
  for (const patch of [
    { pubkey: "c".repeat(64) },
    { kind: 7 },
    { tags: [["a", `30177:${"c".repeat(64)}:${agent}`]] },
    { tags: [["a", `30178:${viewer}:${agent}`]] },
    { tags: [["a", `30177:${viewer}:invalid`]] },
    {
      tags: [
        ["a", `30177:${viewer}:${agent}`],
        ["e", "f".repeat(64)],
      ],
    },
    {
      tags: [
        ["a", `30078:${viewer}:x`],
        ["a", `30177:${viewer}:${agent}`],
      ],
    },
  ])
    expect(agentRecordDeletions([deletion(patch)], viewer)).toEqual([]);
});
