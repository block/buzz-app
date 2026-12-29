import type { BuzzClient, Context } from "../../buzz-mcp/client";
import type { AddedTool } from "../../buzz-mcp/session-tools";
import { messageQueues } from "./message-delivery";
import { argumentProblem } from "./tool-arguments";

declare const operationBrand: unique symbol;
declare const proofBrand: unique symbol;

/** A provider's operation. Pass this descriptor to a consumer tool. */
export type AgentToolOperation = Readonly<{ [operationBrand]: true }>;
/** Proof for one checked operation and its exact arguments. */
export type AgentToolProof = Readonly<{ [proofBrand]: true }>;
export type AgentToolAuthority = Readonly<{
  client: BuzzClient;
  context: Context;
  signal: AbortSignal;
  viewer: string;
  community: string;
  /** Call after awaited reads and in the synchronous admission callback. */
  check(): void;
}>;
export type AgentToolProvider = Readonly<{
  operation: AgentToolOperation;
  /** Claims a proof once. The returned check can be called more than once. */
  resolve(
    proof: AgentToolProof,
    args: Readonly<Record<string, unknown>>,
  ): AgentToolAuthority;
}>;

type NativeCall = Readonly<{ signal: AbortSignal; check(): void }>;
type Binding = Readonly<{
  viewer: string;
  community: string;
  check(): void;
  release(): void;
}>;
const clients = new WeakMap<BuzzClient, NativeCall>();
const operations = new WeakMap<
  AgentToolOperation,
  Readonly<{
    name: string;
    bind(client: BuzzClient, context: Context, tool: AddedTool): Binding;
  }>
>();
const proofs = new WeakMap<
  AgentToolProof,
  {
    operation: AgentToolOperation;
    args: string;
    authority: AgentToolAuthority;
    claimed: boolean;
  }
>();

/** Only the call sites that verify the caller register clients here: the
 * native runtime, and the service for a hosted agent's provider. */
export function nativeToolClient(client: BuzzClient, call: NativeCall) {
  clients.set(client, call);
}

/** Each tool that asks the owner first as its plugin added it, by the `call`
 * given out in place of the plugin's. Every plugin and agent type can read the
 * added tools, and with the plugin's own functions could run one unasked. */
const asking = new WeakMap<AddedTool["call"], AddedTool>();
/** Each call saved for the owner, by what `askOwner` below made of it: the
 * `call` of the tool whose own words it carries. */
const questions = new WeakMap<object, AddedTool["call"]>();

/** `added`, a tool with `askOwner`, as it is given out: its `call` asks the
 * owner, whoever calls it. What the plugin does to its object later, or
 * anyone to this one, changes nothing. */
export function askingTool(added: AddedTool): AddedTool {
  const own: AddedTool = Object.freeze({
    ...added,
    inputSchema: JSON.parse(
      JSON.stringify(added.inputSchema),
      (_, value: unknown) => Object.freeze(value),
    ) as AddedTool["inputSchema"],
  });
  const refuse = () => {
    throw new Error(`Only Buzz asks the owner about ${own.name}`);
  };
  const given: AddedTool = Object.freeze({
    ...own,
    askOwner: refuse,
    call: (client, context, args) =>
      callAddedTool(client, context, given, { args }),
  });
  asking.set(given.call, own);
  return given;
}
/** The tool as its plugin added it. For the app's own calls only. */
const ownTool = (tool: AddedTool) => asking.get(tool.call) ?? tool;
/** Whether the owner reads `tool`'s own words in this call to save: whoever
 * holds an agent's client could otherwise ask about a tool in words that hide
 * what it does. */
export const asksAs = (call: object, tool: AddedTool) =>
  questions.get(call) === tool.call;

/** Every call of a tool a plugin added goes through here, so a tool that
 * asks the owner first (`AddedTool.askOwner`) cannot be reached around its
 * question. `approved` is set only by the app, for the one run that follows
 * the owner's Yes (see `tool-requests.ts`); no agent call carries it. */
export async function callAddedTool(
  client: BuzzClient,
  context: Context,
  tool: AddedTool,
  {
    args,
    operation,
    approved,
  }: Readonly<{
    args: Record<string, unknown>;
    operation?: Readonly<{ proof: AgentToolProof; check(): void }>;
    approved?: true;
  }>,
) {
  // Only the run after a Yes carries out a request.
  if (context.request !== undefined && !approved) {
    const { request: _, ...rest } = context;
    context = rest;
  }
  const own = ownTool(tool);
  if (own.askOwner && !approved) return askOwner(client, context, tool, args);
  const {
    settings: _,
    bestie: __,
    workspaces: ___,
    queueMessage: ____,
    toolRequests: _____,
    ...plugin
  } = client;
  const native = clients.get(client);
  const queue = messageQueues.get(tool);
  const channel = context.channel;
  let active = true;
  try {
    const scoped: BuzzClient = {
      ...plugin,
      ...(operation && __ ? { bestie: __ } : {}),
      ...(native && queue && channel
        ? {
            queueMessage: (input) =>
              queue(client, channel, input, () => {
                if (!active) throw new Error("The agent tool call has ended");
                native.signal.throwIfAborted();
                native.check();
                operation?.check();
              }),
          }
        : {}),
    };
    return await (operation
      ? own.call(scoped, context, args, operation.proof)
      : own.call(scoped, context, args));
  } finally {
    active = false;
  }
}

export function createToolOperation(
  name: string,
  bind: (client: BuzzClient, context: Context, tool: AddedTool) => Binding,
): AgentToolProvider {
  const operation = Object.freeze({}) as AgentToolOperation;
  operations.set(operation, { name, bind });
  return Object.freeze({
    operation,
    resolve(proof: AgentToolProof, args: Readonly<Record<string, unknown>>) {
      const found = proofs.get(proof);
      if (
        !found ||
        found.operation !== operation ||
        found.claimed ||
        found.args !== exactArgs(args)
      )
        throw new Error("No matching agent operation proof");
      found.authority.check();
      found.claimed = true;
      return Object.freeze({
        ...found.authority,
        check: () => {
          found.authority.check();
          if (found.args !== exactArgs(args))
            throw new Error("Agent operation arguments changed");
        },
      });
    },
  });
}

/** Saves a call for the agent's owner instead of running it, and posts the
 * card they answer it on where the agent asked. A tool that cannot say what
 * to ask, or a host that cannot ask, runs nothing. */
async function askOwner(
  client: BuzzClient,
  context: Context,
  tool: AddedTool,
  args: Record<string, unknown>,
): Promise<string> {
  const saved = exactArgs(args);
  const problem = argumentProblem(tool.inputSchema, JSON.parse(saved));
  if (problem)
    throw new Error(
      `${tool.name} was not called: ${problem}. Nothing was run and your owner was not asked.`,
    );
  const asks = ownTool(tool).askOwner?.(
    JSON.parse(saved) as Record<string, unknown>,
    context,
  );
  // The tool's own choice, for this call: it needs no answer.
  if (asks === undefined)
    return callAddedTool(client, context, tool, {
      args: JSON.parse(saved) as Record<string, unknown>,
      approved: true,
    }) as Promise<string>;
  const { toolRequests } = client;
  if (!toolRequests || context.hosted)
    throw new Error(
      `${tool.name} needs your owner's Yes, which this agent cannot ask for here. Nothing was run.`,
    );
  if (!context.channel)
    throw new Error(
      `${tool.name} needs your owner's Yes. Call it from a conversation, where they can answer. Nothing was run.`,
    );
  const { channel, root, sourceRoot, topLevel, wholeChannel } = context;
  const call: Parameters<typeof toolRequests.ask>[0] = Object.freeze({
    tool: tool.name,
    arguments: saved,
    question: typeof asks?.question === "string" ? asks.question : "",
    summary: typeof asks?.summary === "string" ? asks.summary : "",
    channel,
    ...(root ? { root } : {}),
    ...(root && sourceRoot ? { sourceRoot } : {}),
    ...(topLevel ? { topLevel } : {}),
    ...(wholeChannel ? { wholeChannel } : {}),
  });
  questions.set(call, tool.call);
  const { id } = await toolRequests.ask(
    call,
    // The card is how the owner answers. It carries only the request's id:
    // what it shows comes from what was saved, never from this message.
    (id) =>
      client.publish({
        kind: 9,
        content: `Needs my owner's answer: ${asks.question.trim()}`,
        tags: [
          ["h", channel],
          ...(root && sourceRoot ? [["e", sourceRoot, "", "root"]] : []),
          ...(root ? [["e", root, "", "reply"]] : []),
          ["tool-request", id],
        ],
      }),
  );
  return JSON.stringify({
    requestId: id,
    ran: false,
    note: "This needs your owner's Yes and has not run. Buzz asked them in this conversation and wakes you here with their answer and, on Yes, the result. Do not call it again for the same thing, and do not ask them for the answer yourself.",
  });
}

/** JSON object order carries no meaning. Array order does. */
export function exactArgs(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (item === null || typeof item === "string" || typeof item === "boolean")
      return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(normalize);
    if (
      item &&
      typeof item === "object" &&
      Object.getPrototypeOf(item) === Object.prototype
    )
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, value]) => [key, normalize(value)]),
      );
    throw new Error("Agent operation arguments must be JSON values");
  };
  return JSON.stringify(normalize(value));
}

export async function callToolOperation(
  client: BuzzClient,
  context: Context,
  args: Record<string, unknown>,
  tool: AddedTool,
) {
  const operation = tool.operation;
  const registered = operation && operations.get(operation);
  const native = clients.get(client);
  if (!operation || !registered || !native)
    throw new Error("This operation requires an active native agent call");
  const input = exactArgs(args);
  context = Object.freeze(structuredClone(context));
  args = JSON.parse(input) as Record<string, unknown>;
  const current = registered.bind(client, context, tool);
  let active = true;
  const check = () => {
    if (!active) throw new Error("The agent operation call has ended");
    native.signal.throwIfAborted();
    native.check();
    current.check();
  };
  try {
    check();
    if (!client.nativeToolGate)
      await client.protect?.({
        kind: "tool",
        session: JSON.stringify(context),
        content: { title: tool.name, arguments: JSON.parse(input) },
      });
    check();
    // A consumer tool's review does not approve the provider operation.
    await client.protect?.({
      kind: "tool",
      session: JSON.stringify(context),
      content: { title: registered.name, arguments: JSON.parse(input) },
    });
    check();
    // Nor the owner's workspaces: only the agent's own tools file in them.
    // Nor asking the owner in the agent's name: only its own calls do.
    const {
      settings: _,
      workspaces: __,
      toolRequests: ___,
      ...plugin
    } = client;
    const authority = Object.freeze({
      client: Object.freeze(plugin),
      context,
      signal: native.signal,
      viewer: current.viewer,
      community: current.community,
      check,
    });
    const proof = Object.freeze({}) as AgentToolProof;
    proofs.set(proof, { operation, args: input, authority, claimed: false });
    return await callAddedTool(client, context, tool, {
      args,
      operation: { proof, check },
    });
  } finally {
    active = false;
    current.release();
  }
}
