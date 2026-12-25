// An agent's calls to the plugin tools that wait for its owner. Such a call
// does not run: it is saved here whole, the owner answers it on a card in the
// agent's conversation, and on Yes the app itself calls the tool with the
// saved arguments, once. An agent's tools reach nothing here but `ask`.
//
// Requests live in agent storage, one key each, so an answer after a restart
// still finds its request. Every answer is first claimed under the request's
// own answer key, which agent storage adds only where none is, in one step,
// for every program that runs this machine's agents. So a request has one
// answer for all time: a Yes can never follow a No, and a Yes runs the tool
// at most once. A Yes whose outcome was never saved was cut off mid-run: it
// is reported as unknown instead of being run again (`interrupted`).
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { REPLY_URL } from "../../buzz-mcp/reply-url";
import type { Reply } from "../../buzz-mcp/tools";
import { freezeArray } from "../../shared/freeze-array.ts";
import type { WakeReceipt } from "./runner";
import type { AgentScanOptions, AgentStore } from "./store";

/** The built-in feature that draws the owner's card, as `pluginOwner.id`
 * names it. Only it may answer a request (`Agents.toolRequestReview`). */
export const TOOL_REQUEST_REVIEWER = "buzz.tool-requests";
export const TOOL_REQUEST_PREFIX = "buzz.agents.tool-requests.v1:";
const ANSWER_PREFIX = "buzz.agents.tool-request-answers.v1:";
/** Whether agent storage keeps a request, or an answer to one, under `key`. */
export const isToolRequestKey = (key: string) =>
  key.startsWith(TOOL_REQUEST_PREFIX) || key.startsWith(ANSWER_PREFIX);

/** The longest question, summary and arguments an owner is asked to read. A
 * longer one is refused, never shortened: the owner sees all of what a Yes
 * runs. */
export const QUESTION_MAX = 120;
export const SUMMARY_MAX = 200;
export const ARGUMENTS_MAX = 4000;
export const NOTE_MAX = 500;
/** The longest request saved, as JSON. Its words and arguments have limits of
 * their own; this one also covers the names and ids around them. */
const REQUEST_MAX = 16_000;
/** As plugin requests are: few at once for each agent. */
const PENDING_MAX = 16;
/** How long an unanswered request can still be answered. */
export const EXPIRES_MS = 7 * 86_400_000;
/** How long an answered request is kept after its agent was told. */
const KEPT_MS = 7 * 86_400_000;
/** How long any request is kept at all. */
const FORGOTTEN_MS = 30 * 86_400_000;
/** How long until an answer that no turn took is told again, doubled each
 * time up to the most. */
const TELL_AGAIN_MS = 60_000;
const TELL_AGAIN_MAX_MS = 3_600_000;
/** The longest result, or error, saved for the agent. */
const RESULT_MAX = 256 * 1024;
/** How many whole replies are held in memory. */
const REPLIES_MAX = 16;

/** How an approved call that answered with `reply` is saved. */
function doneWith(reply: Reply): ToolRequestOutcome {
  // As text, whatever a plugin answered with.
  const text = String(typeof reply === "string" ? reply : (reply.text ?? ""));
  const kept =
    text.length > RESULT_MAX
      ? `(The result was too long to keep: ${text.length} characters.)`
      : text;
  if (typeof reply === "string" && kept === text)
    return { status: "done", result: text };
  const image =
    typeof reply === "string" ? [] : ["(The tool answered with an image.)"];
  return {
    status: "done",
    result: [...(kept ? [kept] : []), ...image].join("\n"),
    partial: true,
  };
}

/** How an approved call that threw `error` is saved. */
function failedWith(error: unknown): ToolRequestOutcome {
  const text = String(error instanceof Error ? error.message : error);
  return {
    status: "failed",
    error:
      text.length > RESULT_MAX
        ? `${text.slice(0, RESULT_MAX).replace(/[\ud800-\udbff]$/, "")}\n(The rest of this error was left out. It had ${text.length} characters.)`
        : text,
  };
}

export type ToolRequestOutcome =
  /** `partial` when the tool answered with more than `result`: an image, or
   * a text too long to save (see `reply`). */
  | Readonly<{ status: "done"; result: string; partial?: true }>
  | Readonly<{ status: "failed"; error: string }>
  /** The run was cut off before the tool answered: the app or the agent
   * stopped, or the plugin was turned off. It may or may not have acted, and
   * it is not called again. */
  | Readonly<{ status: "unknown" }>;

export type ToolRequest = Readonly<{
  id: string;
  /** The agent that asked: its membership key, pubkey and name then. */
  agent: string;
  pubkey: string;
  name: string;
  owner: string;
  /** The plugin whose tool it is, and the tool. Another plugin's tool of the
   * same name is never run for it. */
  plugin: string;
  tool: string;
  /** The call's arguments as canonical JSON. Exactly these run on Yes. */
  arguments: string;
  /** The tool's own words for this call. */
  question: string;
  summary: string;
  /** The conversation the agent asked from, where it hears the answer. */
  channel: string;
  root?: string;
  /** The physical thread when `root` is an invocation subthread. */
  sourceRoot?: string;
  /** How that conversation is kept, as the call's `Context` said. */
  topLevel?: boolean;
  wholeChannel?: boolean;
  askedAt: number;
  /** Whether the card was posted in that conversation. */
  posted?: true;
  state: "pending" | "approved" | "denied" | "changed";
  /** What the owner wants changed. */
  note?: string;
  decidedAt?: number;
  /** Set once an approved call has ended. */
  outcome?: ToolRequestOutcome;
  /** Whether a turn of the agent took the answer. */
  delivered?: true;
}>;

/** A hash of everything of a request the owner reads and a Yes runs. The card
 * sends the one of what it showed, and only that request is run. */
export const requestHash = (request: ToolRequest) =>
  bytesToHex(
    sha256(
      utf8ToBytes(
        JSON.stringify([
          request.id,
          request.agent,
          request.pubkey,
          request.name,
          request.owner,
          request.plugin,
          request.tool,
          request.arguments,
          request.question,
          request.summary,
          request.channel,
          request.root ?? null,
          request.sourceRoot ?? null,
          request.topLevel ?? null,
          request.wholeChannel ?? null,
          request.askedAt,
        ]),
      ),
    ),
  );

export type ToolRequestInput = Pick<
  ToolRequest,
  | "agent"
  | "pubkey"
  | "name"
  | "owner"
  | "plugin"
  | "tool"
  | "arguments"
  | "question"
  | "summary"
  | "channel"
  | "root"
  | "sourceRoot"
  | "topLevel"
  | "wholeChannel"
>;

/** What one agent's tool calls reach: asking, and nothing else. */
export type AgentToolRequests = Readonly<{
  /** `post` publishes the card for the request with this id. A request it
   * cannot post is taken back, and the call throws. */
  ask(
    input: Pick<
      ToolRequestInput,
      | "tool"
      | "arguments"
      | "question"
      | "summary"
      | "channel"
      | "root"
      | "sourceRoot"
      | "topLevel"
      | "wholeChannel"
    >,
    post: (id: string) => Promise<unknown>,
  ): Promise<Readonly<{ id: string }>>;
  /** The whole answer of the agent's approved call, while it is held. */
  reply(id: string): Reply | undefined;
}>;

export type ToolRequests = ReturnType<typeof createToolRequests>;

type Answer = Readonly<{
  answer: "approved" | "denied" | "changed";
  note?: string;
  at: number;
  /** The claim's own id, which tells its writer that it won. */
  claim: string;
  /** How the approved call ended. Only the program that ran it writes this,
   * so no other can replace it. */
  outcome?: ToolRequestOutcome;
}>;

/** Agent storage without the saved requests and answers, as plugins get it:
 * whoever could write them there could change what a Yes runs, or answer. */
export function withoutToolRequests(store: AgentStore): AgentStore {
  const kept = (key: string) => !isToolRequestKey(key);
  const check = (key: string) => {
    if (!kept(key)) throw new Error("Tool requests are not in this storage");
  };
  const { readEntry } = store;
  return Object.freeze({
    ...store,
    keys: () => store.keys().filter(kept),
    get: (key) => (kept(key) ? store.get(key) : null),
    read: async (key) => (kept(key) ? store.read(key) : null),
    ...(readEntry && {
      readEntry: async (key) => (kept(key) ? readEntry(key) : null),
    }),
    scan: async (prefix, options) => {
      const found = await store.scan(prefix, options);
      const entries = Object.entries(found);
      const shown = entries.filter(([key]) => kept(key));
      return shown.length === entries.length
        ? found
        : Object.fromEntries(shown);
    },
    set: async (key, ...rest) => {
      check(key);
      return store.set(key, ...rest);
    },
    add: async (key, value) => {
      check(key);
      return store.add(key, value);
    },
  } satisfies AgentStore);
}

/** One request as the plugin whose tool it calls may read it. */
export type ApprovedToolRequest = Readonly<{
  id: string;
  tool: string;
  args: Readonly<Record<string, unknown>>;
  /** "approved" only while the app runs the call; then how it ended. */
  state: "approved" | ToolRequestOutcome["status"];
}>;
export type PendingToolRequest = Readonly<{
  id: string;
  /** The pubkey of the agent that asked. */
  agent: string;
  tool: string;
  args: Readonly<Record<string, unknown>>;
  question: string;
  channel: string;
  root?: string;
  askedAt: number;
}>;
/** One array for every read that finds nothing, so a store sees no change. */
export const NONE_PENDING: readonly PendingToolRequest[] = freezeArray([]);
/** A request's arguments as a copy nothing can change. */
const argsOf = (request: ToolRequest) =>
  JSON.parse(request.arguments, (_, value: unknown) =>
    Object.freeze(value),
  ) as Readonly<Record<string, unknown>>;

const oneLine = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
/** Scripts whose spelling uses the joiners U+200C and U+200D. */
const JOINING_SCRIPTS = [
  "Arabic",
  "Bengali",
  "Devanagari",
  "Gujarati",
  "Gurmukhi",
  "Kannada",
  "Malayalam",
  "Oriya",
  "Sinhala",
  "Tamil",
  "Telugu",
];
/** Ordinary writing that holds such characters: an emoji with its variation
 * selector, U+200D between the pictures of one emoji, and either joiner
 * between two letters of one such script, whose marks may follow a letter. */
const WRITTEN = [
  String.raw`(?:\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}*\u200d)*\p{Extended_Pictographic}[\ufe0e\ufe0f]?`,
  String.raw`[\ufe0e\ufe0f]\u20e3`,
  ...JOINING_SCRIPTS.map((script) => {
    const letter = String.raw`(?=\p{L})\p{Script=${script}}(?:(?!\p{Default_Ignorable_Code_Point})\p{M})*`;
    return String.raw`${letter}(?:[\u200c\u200d]${letter})+`;
  }),
].join("|");
/** What shows as nothing, or changes how the text around it reads: control
 * characters, line breaks, every Unicode format character and the other marks
 * that draw blank. Shown raw, they could make a card read as something it is
 * not. `WRITTEN` is matched first and passed over. It must not become a
 * lookbehind: WebKit, which runs the app on macOS and Linux, fails to match
 * one on characters above U+FFFF, as most emoji are. */
const EACH_UNSEEN = new RegExp(
  String.raw`(?:${WRITTEN})|([\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800])`,
  "gu",
);
const escaped = (mark: string) =>
  `\\u${(mark.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`;
const unseenIn = (text: string) =>
  [...text.matchAll(EACH_UNSEEN)].flatMap(([, mark]) => mark ?? []);
const plain = (text: string) => unseenIn(text).length === 0;
/** `text` with each such character but a line break as its `\u` escape. */
export const visible = (text: string) =>
  text.replace(EACH_UNSEEN, (written, mark?: string) =>
    mark === undefined || mark === "\n" ? written : escaped(mark),
  );
/** The first such character in any key or text of saved arguments, as its
 * `\u` escape. Line breaks and tabs are ordinary in a text argument. */
function hiddenIn(saved: string) {
  let found: string | undefined;
  const look = (text: string) => {
    for (const mark of unseenIn(text))
      if (!/[\n\r\t]/.test(mark)) found ??= escaped(mark);
  };
  JSON.parse(saved, (key, value: unknown) => {
    look(key);
    if (typeof value === "string") look(value);
    return value;
  });
  return found;
}

/** Why a tool's words for a call cannot be shown as they are; undefined when
 * they can. */
export function unshowable(question: string, summary: string) {
  if (!question) return "its question is missing";
  if (question.length > QUESTION_MAX)
    return `its question has ${question.length} characters; the most is ${QUESTION_MAX}`;
  if (summary.length > SUMMARY_MAX)
    return `its summary has ${summary.length} characters; the most is ${SUMMARY_MAX}`;
  if (!plain(question) || !plain(summary))
    return "its question and summary must each be one line of plain text";
  return undefined;
}

const STATES = ["pending", "approved", "denied", "changed"];
const parsed = (value: string | undefined): ToolRequest | undefined => {
  try {
    const request = JSON.parse(value ?? "") as ToolRequest;
    return request &&
      typeof request.id === "string" &&
      typeof request.agent === "string" &&
      typeof request.tool === "string" &&
      typeof request.arguments === "string" &&
      STATES.includes(request.state)
      ? request
      : undefined;
  } catch {
    return undefined;
  }
};
const answerOf = (value: string | undefined): Answer | undefined => {
  try {
    const answer = JSON.parse(value ?? "") as Answer;
    return answer && STATES.includes(answer.answer) ? answer : undefined;
  } catch {
    return undefined;
  }
};
/** Whether `request` ended in another way than `than`. */
const endedElse = (request: ToolRequest, than: ToolRequest) =>
  request.outcome?.status !== than.outcome?.status;
/** `request` as its claimed answer says it is. The answer is saved before
 * the request, so it wins where the two differ. */
function answered(request: ToolRequest, answer: Answer | undefined) {
  if (answer?.outcome && answer.outcome.status !== request.outcome?.status) {
    // An agent told that the call was cut off is told how it did end.
    const { delivered: _, ...rest } = request;
    request = Object.freeze({ ...rest, outcome: answer.outcome });
  }
  if (!answer || request.state === answer.answer) return request;
  const { note: _, ...rest } = request;
  return Object.freeze({
    ...rest,
    state: answer.answer,
    decidedAt: answer.at,
    ...(answer.answer === "changed" ? { note: answer.note ?? "" } : {}),
  });
}

export const toolRequestExpired = (request: ToolRequest, now: number) =>
  request.state === "pending" && now - request.askedAt > EXPIRES_MS;

export function createToolRequests(
  store: AgentStore,
  now: () => number = Date.now,
) {
  const requests = new Map<string, ToolRequest>();
  /** This program's own changes, in order, and each request's last one: what
   * was read before a change does not undo it. */
  let edits = 0;
  const edited = new Map<string, number>();
  const put = (id: string, request: ToolRequest | undefined) => {
    edited.set(id, ++edits);
    if (request) requests.set(id, request);
    else requests.delete(id);
  };
  /** Answers on their way to their agents, in a queue or a starting turn. */
  const telling = new Set<string>();
  /** When to tell an answer again that no turn took. */
  const again = new Map<string, { at: number; delay: number }>();
  /** Requests this program is answering, or running, now. */
  const busy = new Set<string>();
  /** Requests whose approved call this program is in now. */
  const running = new Set<string>();
  /** Requests being saved for the first time and posted, by id: the same
   * call asked again meanwhile ends as they do. */
  const asking = new Map<string, Promise<ToolRequest>>();
  /** The last answers that are not saved whole, by request, oldest first.
   * Agent storage is for small records, so a restart loses them. */
  const replies = new Map<string, Reply>();
  /** Requests whose last change, or removal, could not be saved. It is tried
   * again with each `refresh`, so what is saved comes to say what the card and
   * the agent were told. */
  const unsaved = new Set<string>();
  const listeners = new Set<() => void>();
  let list: readonly ToolRequest[] = freezeArray([]);
  /** Each plugin's waiting requests, the same array until they change. */
  const waitingFor = new Map<string, readonly PendingToolRequest[]>();
  const notify = () => {
    list = freezeArray(
      [...requests.values()].sort((a, b) => a.askedAt - b.askedAt),
    );
    for (const listener of listeners) listener();
  };
  /** Saves a change of a request already saved. This program's copy changes
   * at once; the save follows. An answer's own key already holds what matters,
   * so a failed save here loses no answer. What another program saved
   * meanwhile stays when it is further along: an answer, or how a call ended
   * where this one knows of no end. */
  async function save(request: ToolRequest) {
    const next = Object.freeze(request);
    put(next.id, next);
    notify();
    let kept: ToolRequest | undefined;
    let failed = false;
    await store
      .set(
        TOOL_REQUEST_PREFIX + next.id,
        JSON.stringify(next),
        (saved, value) => {
          const held = parsed(saved ?? undefined);
          const ended = ({ outcome }: ToolRequest) =>
            !!outcome && outcome.status !== "unknown";
          if (
            !held ||
            !(
              (ended(held) && !ended(next)) ||
              (held.state !== "pending" && next.state === "pending")
            )
          )
            return value;
          kept = held;
          return false;
        },
      )
      .catch((error: unknown) => {
        if (kept) return;
        failed = true;
        console.warn("A tool request could not be saved", error);
      });
    if (failed) unsaved.add(next.id);
    else unsaved.delete(next.id);
    if (!kept) return next;
    put(next.id, kept);
    notify();
    return kept;
  }
  /** Saves with its answer how request `id`'s call ended. Only the program
   * that ran it does: another may have taken the agent and be ending this
   * request as cut off. */
  const saveOutcome = (id: string, outcome: ToolRequestOutcome) =>
    store
      .set(ANSWER_PREFIX + id, "", (saved) => {
        const answer = answerOf(saved ?? undefined);
        return !!answer && JSON.stringify({ ...answer, outcome });
      })
      .catch((error: unknown) =>
        console.warn("A tool's result could not be saved", error),
      );
  /** Saves again what could not be saved. */
  async function saveAgain() {
    for (const id of [...unsaved]) {
      if (busy.has(id)) continue;
      const outcome = requests.get(id)?.outcome;
      if (outcome && outcome.status !== "unknown")
        await saveOutcome(id, outcome);
      const request = requests.get(id);
      if (request) await save(request);
      else
        await store.set(TOOL_REQUEST_PREFIX + id, null).then(
          () => unsaved.delete(id),
          () => {},
        );
    }
  }
  /** Reads what is saved, by this program or another that runs this
   * machine's agents, and notifies when that changes a copy here. A request
   * this program is answering keeps its copy, and no copy goes back to an
   * earlier state. */
  async function read(options?: AgentScanOptions) {
    const since = edits;
    const [saved, answers] = await Promise.all([
      store.scan(TOOL_REQUEST_PREFIX, options),
      store.scan(ANSWER_PREFIX, options),
    ]);
    const newer = (id: string) => busy.has(id) || (edited.get(id) ?? 0) > since;
    let changed = false;
    for (const id of [...requests.keys()])
      if (!(TOOL_REQUEST_PREFIX + id in saved) && !newer(id))
        changed = requests.delete(id);
    for (const value of Object.values(saved)) {
      const stored = parsed(value);
      if (!stored || newer(stored.id)) continue;
      // Taken back here, though not yet removed.
      if (unsaved.has(stored.id) && !requests.has(stored.id)) continue;
      const request = answered(
        stored,
        answerOf(answers[ANSWER_PREFIX + stored.id]),
      );
      const held = requests.get(request.id);
      if (held && held.state !== "pending" && !request.outcome && held.outcome)
        continue;
      const next =
        held?.delivered && !request.delivered && !endedElse(request, held)
          ? Object.freeze({ ...request, delivered: true as const })
          : request;
      if (JSON.stringify(next) === JSON.stringify(held)) continue;
      requests.set(next.id, next);
      changed = true;
    }
    if (changed) notify();
  }
  const loaded = (async () => {
    await read();
    for (const request of [...requests.values()]) {
      const age = now() - (request.decidedAt ?? request.askedAt);
      // An answer its agent never took, or a request nobody answered, goes
      // too in the end.
      if (age <= (request.delivered ? KEPT_MS : FORGOTTEN_MS)) continue;
      requests.delete(request.id);
      await store.set(TOOL_REQUEST_PREFIX + request.id, null);
      await store.set(ANSWER_PREFIX + request.id, null);
    }
    notify();
  })();
  // Each caller sees the failure; nothing runs from a store it cannot read.
  loaded.catch(() => {});
  const open = (id: string) => {
    const request = requests.get(id);
    if (!request) throw new Error("No such request on this device");
    if (request.state !== "pending")
      throw new Error("This request was already answered");
    if (busy.has(id)) throw new Error("This request is being answered");
    if (toolRequestExpired(request, now()))
      throw new Error("This request has expired");
    return request;
  };
  /** Claims the one answer `id` will ever have. Throws when it has one. */
  async function claim(
    request: ToolRequest,
    answer: Answer["answer"],
    note?: string,
  ) {
    const mine: Answer = {
      answer,
      ...(note ? { note } : {}),
      at: now(),
      claim: crypto.randomUUID(),
    };
    const kept = answerOf(
      await store.add(ANSWER_PREFIX + request.id, JSON.stringify(mine)),
    );
    if (kept?.claim === mine.claim) return answered(request, mine);
    // Another window or program answered first: show what it said.
    put(request.id, answered(request, kept));
    notify();
    throw new Error("This request was already answered");
  }

  return {
    /** Settles once saved requests are read. */
    ready: loaded,
    get: (id: string) => requests.get(id),
    /** Every request held, oldest first. The same array until one changes. */
    snapshot: () => list,
    /** The whole answer of request `id`'s call, when it was not saved whole
     * and is still held; only for the `agent` that asked. */
    reply: (agent: string, id: string) =>
      requests.get(id)?.agent === agent ? replies.get(id) : undefined,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async refresh(options?: AgentScanOptions) {
      await loaded;
      await saveAgain();
      await read(options);
    },
    /** Saves a call for the owner and has `post` publish its card. The same
     * pending call by the same agent is one request, however often it asks.
     * Throws, in words for the agent, when it cannot be shown whole, saved or
     * posted; nothing is then left waiting. */
    async ask(
      input: ToolRequestInput,
      post: (request: ToolRequest) => Promise<unknown>,
    ) {
      await loaded;
      const question = oneLine(input.question);
      const summary = oneLine(input.summary);
      const refusal = unshowable(question, summary);
      if (refusal)
        throw new Error(
          `${input.tool} needs your owner's Yes, but ${refusal}. Tell your owner; nothing was run.`,
        );
      if (input.arguments.length > ARGUMENTS_MAX)
        throw new Error(
          `${input.tool} needs your owner's Yes, and these arguments are too long to show them in full (${input.arguments.length} characters; the most is ${ARGUMENTS_MAX}). Shorten them and call it again; nothing was run.`,
        );
      const hidden = hiddenIn(input.arguments);
      if (hidden)
        throw new Error(
          `${input.tool} needs your owner's Yes, and these arguments hold a character they could not see (${hidden}). Leave it out and call it again; nothing was run.`,
        );
      const waiting = [...requests.values()].filter(
        (request) =>
          request.agent === input.agent &&
          request.state === "pending" &&
          !toolRequestExpired(request, now()),
      );
      const same = waiting.find(
        (request) =>
          request.plugin === input.plugin &&
          request.tool === input.tool &&
          request.arguments === input.arguments &&
          request.channel === input.channel &&
          request.root === input.root,
      );
      if (!same && waiting.length >= PENDING_MAX)
        throw new Error(
          "Your owner has not answered your earlier requests yet. Wait for those answers first; nothing was run.",
        );
      const opening = same && asking.get(same.id);
      if (opening) return opening;
      if (same && (same.posted || busy.has(same.id))) return same;
      const { root, ...rest } = input;
      const request =
        same ??
        Object.freeze<ToolRequest>({
          ...rest,
          ...(root ? { root } : {}),
          question,
          summary,
          id: crypto.randomUUID(),
          askedAt: now(),
          state: "pending",
        });
      if (JSON.stringify(request).length > REQUEST_MAX)
        throw new Error(
          `${input.tool} needs your owner's Yes, but the names and ids of this call are too long to save. Nothing was run.`,
        );
      const { id } = request;
      let step = "saving";
      busy.add(id);
      const done = (async () => {
        try {
          // One asked again before its card went up, as after a crash, is
          // saved already. A Yes runs only what is saved, so without that
          // there is nothing to ask.
          if (!same) {
            put(id, request);
            await store.set(TOOL_REQUEST_PREFIX + id, JSON.stringify(request));
            notify();
          }
          step = "posting";
          await post(request);
          return await save({ ...request, posted: true });
        } catch (error) {
          // The card is how the owner answers, so a request that cannot be
          // posted is taken back instead of waiting where nobody sees it.
          put(id, undefined);
          notify();
          await store
            .set(TOOL_REQUEST_PREFIX + id, null)
            .catch(() => unsaved.add(id));
          throw new Error(
            `${input.tool} needs your owner's Yes, and ${step} the request failed: ${error instanceof Error ? error.message : String(error)}. Nothing was run; call it again.`,
          );
        } finally {
          busy.delete(id);
          asking.delete(id);
        }
      })();
      asking.set(id, done);
      return done;
    },
    /** The owner's No, or what they want changed. Nothing runs. */
    async answer(id: string, state: "denied" | "changed", note = "") {
      await loaded;
      const request = open(id);
      const text = note.trim();
      if (state === "changed" && !text)
        throw new Error("Say what should change");
      if (text.length > NOTE_MAX)
        throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      busy.add(id);
      try {
        return await save(await claim(request, state, text));
      } finally {
        busy.delete(id);
      }
    },
    /** The owner's Yes to the request whose `requestHash` is `shown`: calls
     * `run` with the request as saved, at most once for all time, and saves
     * how it ended: unknown when `run` was cut off, and so has no result. One
     * saved otherwise than it was shown is refused and stays open, for the
     * owner to read again. `prepare` ends before the request is claimed and
     * throws while the tool cannot run now; the request then stays open. Once
     * claimed, a request is never run again, whatever happens to this call or
     * the app. */
    async approve(
      id: string,
      shown: string,
      run: (request: ToolRequest) => Promise<Reply | undefined>,
      prepare: (request: ToolRequest) => Promise<void> = async () => {},
    ) {
      await loaded;
      open(id);
      const request = parsed(
        (await store.read(TOOL_REQUEST_PREFIX + id)) ?? undefined,
      );
      open(id);
      if (request?.id !== id) throw new Error("This request is not saved");
      if (requestHash(request) !== shown) {
        if (request.state === "pending") put(id, request);
        notify();
        throw new Error(
          "This request is not what was shown. Nothing was run. Read it again before you answer",
        );
      }
      busy.add(id);
      try {
        await prepare(request);
        const claimed = await claim(request, "approved");
        // Before the save tells of the Yes: approved and not running reads as
        // cut off.
        running.add(id);
        const approved = await save(claimed);
        let outcome: ToolRequestOutcome;
        try {
          const result = await run(approved);
          outcome =
            result === undefined ? { status: "unknown" } : doneWith(result);
          if (result !== undefined && "partial" in outcome) {
            replies.set(id, result);
            const [oldest] = replies.keys();
            if (oldest && replies.size > REPLIES_MAX) replies.delete(oldest);
          }
        } catch (error) {
          outcome = failedWith(error);
        }
        // First with the answer, which only this program writes.
        await saveOutcome(id, outcome);
        running.delete(id);
        return await save({ ...approved, outcome });
      } finally {
        running.delete(id);
        busy.delete(id);
      }
    },
    /** What the plugin `plugin` may read of a request for its own tool that
     * `owner`, who is signed in, approved. It counts as approved only while
     * this program runs it, so no saved text, whoever wrote it, passes for a
     * Yes. */
    approvedFor(
      plugin: string,
      owner: string | undefined,
      id: string,
    ): ApprovedToolRequest | undefined {
      const request = requests.get(id);
      if (
        request?.plugin !== plugin ||
        request.owner !== owner ||
        request.state !== "approved"
      )
        return undefined;
      return Object.freeze({
        id,
        tool: request.tool,
        args: argsOf(request),
        state: running.has(id)
          ? "approved"
          : (request.outcome?.status ?? "unknown"),
      });
    },
    /** The requests of `owner`'s agents for `plugin`'s tools whose cards wait
     * for an answer, oldest first. */
    pendingFor(plugin: string, owner: string | undefined) {
      const waiting = list.filter(
        (request) =>
          request.plugin === plugin &&
          request.owner === owner &&
          request.state === "pending" &&
          request.posted &&
          !toolRequestExpired(request, now()),
      );
      const had = waitingFor.get(plugin) ?? NONE_PENDING;
      if (
        had.length === waiting.length &&
        had.every(({ id }, index) => id === waiting[index]?.id)
      )
        return had;
      const next = freezeArray(
        waiting.map((request) =>
          Object.freeze({
            id: request.id,
            agent: request.pubkey,
            tool: request.tool,
            args: argsOf(request),
            question: request.question,
            channel: request.channel,
            ...(request.root ? { root: request.root } : {}),
            askedAt: request.askedAt,
          }),
        ),
      );
      waitingFor.set(plugin, next);
      return next;
    },
    /** Approved requests with no outcome that this program is not running:
     * their run was cut off, or another program is still in it. */
    interrupted: () =>
      list.filter(
        (request) =>
          request.state === "approved" &&
          !request.outcome &&
          !busy.has(request.id),
      ),
    /** Ends an interrupted request as unknown. For the program that runs
     * the request's agent. One that just lost the agent may still be ending
     * its call: what that call returned then wins, whichever saves last. */
    async cutOff(id: string) {
      if (busy.has(id)) return;
      // Another window may have saved the outcome since this one last read.
      await read();
      const request = requests.get(id);
      if (request?.state !== "approved" || request.outcome || busy.has(id))
        return;
      const { delivered: _, ...rest } = request;
      await save({ ...rest, outcome: { status: "unknown" } });
    },
    /** Removes the requests of agents that are `gone`. One whose call may
     * still be running, here or in another window, stays with its answer, so
     * it can't run again; it goes in a later call, once it has ended. */
    async forget(gone: (agent: string) => boolean) {
      await loaded;
      if (![...requests.values()].some(({ agent }) => gone(agent))) return;
      await read();
      for (const request of [...requests.values()]) {
        if (!gone(request.agent) || busy.has(request.id)) continue;
        if (request.state === "approved" && !request.outcome) continue;
        put(request.id, undefined);
        replies.delete(request.id);
        await store.set(TOOL_REQUEST_PREFIX + request.id, null);
        await store.set(ANSWER_PREFIX + request.id, null);
      }
      notify();
    },
    /** Answered requests whose agent is to be told now, oldest first. */
    undelivered: () =>
      list.filter(
        (request) =>
          !request.delivered &&
          !busy.has(request.id) &&
          !telling.has(request.id) &&
          (again.get(request.id)?.at ?? 0) <= now() &&
          (request.state === "denied" ||
            request.state === "changed" ||
            !!request.outcome),
      ),
    /** Follows a wake that tells the agent `request` as it is now. The answer
     * is saved as told only once a turn takes it: until then a restart, or
     * another program that takes the agent, tells it. */
    tell(request: ToolRequest): WakeReceipt & Readonly<{ refused(): void }> {
      const { id } = request;
      telling.add(id);
      let taken = false;
      return {
        accepted() {
          if (taken) return;
          taken = true;
          telling.delete(id);
          again.delete(id);
          const held = requests.get(id);
          // One that ended in another way meanwhile is told once more.
          if (held && !held.delivered && !endedElse(held, request))
            void save({ ...held, delivered: true });
        },
        settled() {
          if (taken || !telling.delete(id)) return;
          const delay = Math.min(
            (again.get(id)?.delay ?? TELL_AGAIN_MS / 2) * 2,
            TELL_AGAIN_MAX_MS,
          );
          again.set(id, { at: now() + delay, delay });
        },
        /** The wake was not queued, so nothing failed: the next try is due. */
        refused: () => void telling.delete(id),
      };
    },
  };
}

/** What the agent is told once its owner answered, or the call ended. `held`
 * is whether the whole of a partial result can still be had. */
export function toolRequestAnswer(request: ToolRequest, held: boolean) {
  const call = `${request.tool} (request ${request.id})`;
  if (request.state === "denied")
    return `Your owner answered No to ${call}. It was not run. Do not ask for the same call again.`;
  if (request.state === "changed")
    return `Your owner wants a change before ${call} runs. It was not run. Their note: ${request.note ?? ""}`;
  const outcome = request.outcome;
  if (outcome?.status === "done")
    return `Your owner answered Yes to ${call}. Buzz ran it once, with the arguments you asked with. Its result:\n${outcome.result}${
      !outcome.partial
        ? ""
        : held
          ? `\nGet the whole result now with media_get, url "${REPLY_URL}${request.id}". Buzz holds it only until it restarts.`
          : "\nThe whole result is gone: Buzz let go of it before you were told. The call is not run again."
    }`;
  if (outcome?.status === "failed")
    return `Your owner answered Yes to ${call}, and it failed: ${outcome.error}\nIt is not tried again. Ask again if it is still needed.`;
  return `Your owner answered Yes to ${call}, but the call was cut off before it answered. It may or may not have happened, and it is not tried again. Check before you ask for it again.`;
}
