// @vitest-environment node
import { expect, it, vi } from "vitest";
import { artifactD } from "../features/agents/agent-config-artifacts";
import { hostModels, publishModels } from "./host-models";

const CHANNEL = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

function writer() {
  const published: { tags: string[][]; content: string }[] = [];
  return {
    published,
    writer: {
      sign: async (template: { tags: string[][]; content: string }) =>
        ({
          ...template,
          id: "e".repeat(64),
          pubkey: "a".repeat(64),
          sig: "",
        }) as never,
      publish: async (event: never) => {
        published.push(event);
      },
    } as never,
  };
}

const head = async (op: string, content: string) => ({
  id: "f".repeat(64),
  content,
  tags: [
    ["d", await artifactD("buzz.agent.models", CHANNEL)],
    ["op", op],
  ],
});

it("test_models_are_looked_up_once_per_type_without_route_ids", async () => {
  const listed = vi.fn(async () => [
    { id: "gpt-5", label: "GPT-5", efforts: ["low", "high"] },
    { id: "route:fast", label: "Fast" },
  ]);
  const models = hostModels(() => [{ key: "codex", hostModels: listed }]);
  const content = await models("codex");
  await models("codex");
  expect(listed).toHaveBeenCalledTimes(1);
  expect(JSON.parse(content ?? "")).toEqual({
    version: 1,
    agentType: "codex",
    models: [{ id: "gpt-5", label: "GPT-5", efforts: ["low", "high"] }],
  });
});

it("test_goose_rows_keep_their_provider", async () => {
  const models = hostModels(() => [
    {
      key: "goose",
      hostModels: async () => [
        { provider: "openai", id: "gpt-5", label: "GPT-5" },
        { provider: "anthropic", id: "gpt-5", label: "GPT-5" },
      ],
    },
  ]);
  expect(JSON.parse((await models("goose")) ?? "").models).toEqual([
    { id: "gpt-5", label: "GPT-5", provider: "openai" },
    { id: "gpt-5", label: "GPT-5", provider: "anthropic" },
  ]);
});

it("test_failed_or_oversized_lists_give_nothing_to_write", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const huge = Array.from({ length: 5000 }, (_, i) => ({
    id: `model-${i}-${"x".repeat(40)}`,
    label: "x".repeat(40),
  }));
  const models = hostModels(() => [
    { key: "a", hostModels: async () => Promise.reject(new Error("down")) },
    { key: "b", hostModels: async () => huge },
    { key: "c", hostModels: async () => [] },
    {
      key: "d",
      hostModels: async () => [{ id: "route:auto", label: "Auto" }],
    },
  ]);
  for (const key of ["a", "b", "c", "d", "pi"])
    expect(await models(key)).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(4);
  warn.mockRestore();
});

it("test_publish_creates_then_updates_with_prev_and_skips_unchanged", async () => {
  const signal = new AbortController().signal;
  const content = async () => '{"version":1}';
  const empty = writer();
  await publishModels(async () => [], empty.writer, CHANNEL, content, signal);
  expect(empty.published[0]?.tags).toContainEqual(["op", "create"]);
  expect(empty.published[0]?.tags).toContainEqual([
    "type",
    "buzz.agent.models",
  ]);

  const old = await head("create", '{"version":0}');
  const changed = writer();
  await publishModels(
    async () => [old] as never,
    changed.writer,
    CHANNEL,
    content,
    signal,
  );
  expect(changed.published[0]?.tags).toContainEqual(["op", "update"]);
  expect(changed.published[0]?.tags).toContainEqual(["prev", old.id]);

  for (const current of [
    await head("update", '{"version":1}'),
    await head("delete", ""),
  ]) {
    const same = writer();
    await publishModels(
      async () => [current] as never,
      same.writer,
      CHANNEL,
      content,
      signal,
    );
    expect(same.published).toEqual([]);
  }

  const none = writer();
  const read = vi.fn(async () => []);
  await publishModels(
    read,
    none.writer,
    CHANNEL,
    async () => undefined,
    signal,
  );
  expect(read).not.toHaveBeenCalled();
  expect(none.published).toEqual([]);
});
