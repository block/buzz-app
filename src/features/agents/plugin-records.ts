import { invoke, isTauri } from "@tauri-apps/api/core";
import { memberAuthority } from "../channel-members/administration-protocol";
import { channelVisibility } from "../relay/channel-details-protocol";
import { channelIdentity } from "../relay/channel-labels";
import { eventDto, type RelayEvent } from "../relay/events";
import type { RelaySession } from "../relay/session";
import {
  ARTIFACT_KIND,
  artifactOp,
  artifactPrev,
  deliver,
} from "./agent-config-artifacts";
import type { AgentToolOperation, AgentToolProof } from "./tool-operation";
import type { AgentKey } from "./membership";

const RECORD_TYPE = "buzz.plugin.record";
const TITLE = "Private plugin data";
const VERSION = /^[0-9a-f]{64}$/;

type PluginRecord = Readonly<{ version: string; value: string }>;
type CommitResult =
  | Readonly<{ status: "committed"; version: string }>
  | Readonly<{ status: "conflict" | "uncertain" }>;

export type PluginRecords = Readonly<{
  operation: AgentToolOperation;
  forTool(
    proof: AgentToolProof,
    args: Readonly<Record<string, unknown>>,
  ): Readonly<{
    read(id: string): Promise<PluginRecord | undefined>;
    prepare(
      id: string,
      expected: string | null,
      value: string,
    ): Promise<string>;
    commit(id: string, submission: string): Promise<CommitResult>;
  }>;
  readOwner(
    agent: AgentKey,
    id: string,
    signal: AbortSignal,
  ): Promise<PluginRecord | undefined>;
}>;

export const pluginRecordsAvailable = () => isTauri();

type Coordinate = Readonly<{ address: string; label: string }>;

export function relayPluginRecords(
  input: Readonly<{
    session: RelaySession;
    community: string;
    owner: string;
    agent: string;
    plugin: string;
    signal: AbortSignal;
    check(): void;
  }>,
) {
  const { session, signal, owner, agent, community, plugin } = input;
  const {
    snapshotRead: snapshot,
    channels: { findLabeled: find },
    configArtifactWriter: writer,
    relayAuthor,
  } = session;
  if (!snapshot || !find || !writer || !relayAuthor)
    throw new Error("Plugin storage is unavailable");
  const readRelay = snapshot;
  const findChannels = find;
  const artifactWriter = writer;
  const relayKey = relayAuthor;

  function check() {
    signal.throwIfAborted();
    input.check();
  }

  type Operation =
    | { action: "locate" }
    | { action: "seal"; channel: string; value: string }
    | { action: "open"; channel: string; event: RelayEvent };

  async function native<T>(id: string, operation: Operation) {
    check();
    const result = await invoke<T>("relay_agent_plugin_record", {
      community,
      scope: { agent, plugin, id },
      operation,
    });
    check();
    return result;
  }

  const locate = (id: string) => native<Coordinate>(id, { action: "locate" });
  const options = { signal, consistency: "strong" as const };

  async function channels(label: string) {
    check();
    const found = await findChannels({ creator: owner, label }, options);
    check();
    return found
      .filter(
        (channel) => channel.channelType === "system" && !channel.archived,
      )
      .map((channel) => channel.id);
  }

  async function confirmHome(channel: string, label: string) {
    check();
    const events = await readRelay(
      [39000, 39001, 39002].map((kind) => ({
        kinds: [kind],
        authors: [relayKey],
        "#d": [channel],
        consistency: "strong",
        limit: 1,
      })),
      { signal },
    );
    check();
    const roster = memberAuthority(events, channel, owner, relayKey);
    const metadata = events.find((event) => event.kind === 39000);
    const identity = metadata && channelIdentity(metadata);
    if (
      !metadata ||
      channelVisibility(metadata) !== "private" ||
      identity?.creator !== owner ||
      !identity.labels.includes(label) ||
      !roster.system ||
      !roster.canManage ||
      roster.roles[owner] !== "owner" ||
      Object.keys(roster.roles).length !== 1
    ) {
      throw new Error(
        "Plugin storage requires a private channel with only its owner",
      );
    }
  }

  function recordHome(event: RelayEvent, address: string) {
    const exact = (name: string) => {
      const tags = event.tags.filter(([key]) => key === name);
      const [tag] = tags;
      return tags.length === 1 && tag?.length === 2 ? tag[1] : undefined;
    };
    const home = exact("h");
    const op = artifactOp(event);
    if (
      event.pubkey !== owner ||
      event.kind !== ARTIFACT_KIND ||
      exact("ar") !== "1" ||
      exact("d") !== address ||
      exact("type") !== RECORD_TYPE ||
      !home ||
      !(
        op === "create" ||
        (op === "update" && VERSION.test(artifactPrev(event) ?? ""))
      )
    ) {
      throw new Error("Invalid plugin record revision");
    }
    return home;
  }

  async function head(address: string, homes: readonly string[]) {
    if (!homes.length) return undefined;
    check();
    const events = await readRelay(
      [
        {
          kinds: [ARTIFACT_KIND],
          artifact: "current",
          "#h": homes,
          "#d": [address],
          limit: 2,
        },
      ],
      { signal },
    );
    check();
    const [event] = events;
    if (!event) return undefined;
    const home = recordHome(event, address);
    if (events.length !== 1 || !homes.includes(home))
      throw new Error("Plugin record head could not be verified");
    return { event, home };
  }

  return {
    async read(id: string): Promise<PluginRecord | undefined> {
      const { address, label } = await locate(id);
      const current = await head(address, await channels(label));
      if (!current) return undefined;
      const { event, home } = current;
      await confirmHome(home, label);
      const value = await native<string>(id, {
        action: "open",
        channel: home,
        event,
      });
      return { version: event.id, value };
    },
    async prepare(id: string, expected: string | null, value: string) {
      if (
        expected !== null &&
        (typeof expected !== "string" || !VERSION.test(expected))
      )
        throw new Error("Invalid expected plugin record version");
      if (
        typeof value !== "string" ||
        new TextEncoder().encode(value).length > 32 * 1024
      )
        throw new Error("Plugin record values must be text of at most 32 KiB");
      const { address, label } = await locate(id);
      const homes = await channels(label);
      const current = await head(address, homes);
      let home = current?.home ?? homes[0];
      if (!home) {
        if (expected !== null)
          throw new Error("Plugin record channel is unavailable");
        check();
        home = await session.channelCreation.create({
          name: TITLE,
          visibility: "private",
          system: true,
          labels: [label],
        });
      }
      await confirmHome(home, label);
      const content = await native<string>(id, {
        action: "seal",
        channel: home,
        value,
      });
      check();
      const event = await artifactWriter.sign(
        {
          kind: ARTIFACT_KIND,
          created_at: Math.floor(Date.now() / 1000),
          content,
          tags: [
            ["ar", "1"],
            ["d", address],
            ["h", home],
            ["title", TITLE],
            ["type", RECORD_TYPE],
            ["op", expected === null ? "create" : "update"],
            ...(expected === null ? [] : [["prev", expected]]),
          ],
        },
        signal,
      );
      check();
      return JSON.stringify(event);
    },
    async commit(id: string, submission: string): Promise<CommitResult> {
      check();
      if (typeof submission !== "string" || submission.length > 100_000)
        throw new Error("Invalid plugin record submission");
      const event = eventDto(JSON.parse(submission));
      const { address, label } = await locate(id);
      const home = recordHome(event, address);
      await confirmHome(home, label);
      await native(id, { action: "open", channel: home, event });
      check();
      const result = await deliver(artifactWriter, event, signal);
      check();
      if (result.status === "accepted")
        return { status: "committed", version: event.id };
      if (result.status === "uncertain") return { status: "uncertain" };
      if (result.refusal === "conflict") return { status: "conflict" };
      throw new Error(
        `The community refused the plugin record write (${result.refusal})`,
      );
    },
  };
}
