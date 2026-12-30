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
  const content = async () =>
    '{"version":1,"agentType":"codex","models":[{"id":"a","label":"A"}]}';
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
    await head(
      "update",
      '{"version":1,"agentType":"codex","models":[{"id":"a","label":"A"}]}',
    ),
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

it("test_paths_are_left_out_but_org_model_ids_kept", async () => {
  const models = hostModels(() => [
    {
      key: "goose",
      hostModels: async () => [
        { provider: "llama", id: "/models/qwen3.gguf", label: "Qwen" },
        { provider: "llama", id: "C:\\models\\x.gguf", label: "X" },
        { provider: "llama", id: "\\\\server\\share\\y.gguf", label: "Y" },
        { provider: "openrouter", id: "openai/gpt-5", label: "GPT-5" },
      ],
    },
  ]);
  expect(JSON.parse((await models("goose")) ?? "").models).toEqual([
    { id: "openai/gpt-5", label: "GPT-5", provider: "openrouter" },
  ]);
});

it("test_an_update_keeps_a_newer_hosts_fields_and_tags", async () => {
  const signal = new AbortController().signal;
  const listed =
    '{"version":1,"agentType":"codex","models":[{"id":"b","label":"B"}]}';
  const newer = {
    ...(await head(
      "update",
      '{"version":1,"agentType":"codex","models":[{"id":"a","label":"A"}],"future":true}',
    )),
  };
  newer.tags.push(["future", "x"]);
  const changed = writer();
  await publishModels(
    async () => [newer] as never,
    changed.writer,
    CHANNEL,
    async () => listed,
    signal,
  );
  const [event] = changed.published;
  expect(JSON.parse(event?.content ?? "")).toMatchObject({
    future: true,
    models: [{ id: "b", label: "B" }],
  });
  expect(event?.tags).toContainEqual(["future", "x"]);

  const current = { ...newer, content: event?.content ?? "" };
  const same = writer();
  await publishModels(
    async () => [current] as never,
    same.writer,
    CHANNEL,
    async () => listed,
    signal,
  );
  expect(same.published).toEqual([]);
});

it("test_a_merged_list_over_the_limit_is_not_written", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const big = await head(
    "update",
    JSON.stringify({
      version: 1,
      agentType: "codex",
      models: [],
      future: "x".repeat(131_072),
    }),
  );
  const none = writer();
  await publishModels(
    async () => [big] as never,
    none.writer,
    CHANNEL,
    async () =>
      '{"version":1,"agentType":"codex","models":[{"id":"a","label":"A"}]}',
    new AbortController().signal,
  );
  expect(none.published).toEqual([]);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

it("test_a_models_newer_field_survives_an_update_that_drops_its_efforts", async () => {
  const signal = new AbortController().signal;
  const old = await head(
    "update",
    JSON.stringify({
      version: 1,
      agentType: "codex",
      models: [{ id: "a", label: "A", efforts: ["low"], future: 1 }],
    }),
  );
  const listed = JSON.stringify({
    version: 1,
    agentType: "codex",
    models: [{ id: "a", label: "A2" }],
  });
  const changed = writer();
  await publishModels(
    async () => [old] as never,
    changed.writer,
    CHANNEL,
    async () => listed,
    signal,
  );
  const content = changed.published[0]?.content ?? "";
  expect(JSON.parse(content).models).toEqual([
    { id: "a", label: "A2", future: 1 },
  ]);

  const same = writer();
  await publishModels(
    async () => [{ ...old, content }] as never,
    same.writer,
    CHANNEL,
    async () => listed,
    signal,
  );
  expect(same.published).toEqual([]);
});
