import type { LocalAgents, LocalAgentsSnapshot } from "../agents/local";
import type {
  LocalAgentSource,
  LocalDecline,
  LocalWork,
} from "../agents/local-activity";

/** Main runs this device's agents. The side window shows their list and live
 * work, and asks main to stop, retry or dismiss, over this channel. */
const channelName = "buzz.side-window.agents";

type WorkKey = Pick<LocalWork, "scope" | "agent" | "messageId">;
type State = Readonly<{
  agents: LocalAgentsSnapshot;
  work: readonly LocalWork[];
  declined: readonly LocalDecline[];
}>;
type Request =
  | { type: "hello" }
  | { type: "refresh" }
  | { type: "interrupt"; id: string; work: WorkKey }
  | { type: "retry"; work: WorkKey }
  | { type: "dismiss"; work: WorkKey };
type Reply =
  | { type: "state"; state: State }
  | { type: "done"; id: string; error?: string };

const keyOf = ({ scope, agent, messageId }: WorkKey): WorkKey => ({
  scope,
  agent,
  messageId,
});

/** Main's half: answers the side window from its own agents. */
export function serveAgentBridge(
  agents: LocalAgents,
  activity: LocalAgentSource,
) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(channelName);
  let queued = false;
  const send = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      const state: State = {
        agents: agents.snapshot(),
        work: activity.work(),
        declined: activity.declined?.() ?? [],
      };
      try {
        channel.postMessage({ type: "state", state } satisfies Reply);
      } catch (error) {
        console.error("Couldn't send agent work to the side window", error);
      }
    });
  };
  channel.onmessage = (event: MessageEvent<Request>) => {
    const request = event.data;
    if (request.type === "hello") send();
    else if (request.type === "refresh") void agents.refresh();
    else if (request.type === "retry") activity.retry?.(request.work);
    else if (request.type === "dismiss") activity.dismissError?.(request.work);
    else if (request.type === "interrupt")
      void Promise.resolve(activity.interrupt?.(request.work)).then(
        () =>
          channel.postMessage({
            type: "done",
            id: request.id,
          } satisfies Reply),
        (error: unknown) =>
          channel.postMessage({
            type: "done",
            id: request.id,
            error: error instanceof Error ? error.message : String(error),
          } satisfies Reply),
      );
  };
  const stopAgents = agents.subscribe(send);
  const stopWork = activity.subscribeWork(send);
  send();
  return () => {
    stopAgents();
    stopWork();
    channel.close();
  };
}

const empty: State = Object.freeze({
  agents: Object.freeze({ status: "loading", agents: Object.freeze([]) }),
  work: Object.freeze([]),
  declined: Object.freeze([]),
});

/** The side window's half: main's agents and their work, read through the channel. */
export function agentBridgeClient() {
  let state = empty;
  const listeners = new Set<() => void>();
  const pending = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();
  const channel =
    typeof BroadcastChannel === "undefined"
      ? undefined
      : new BroadcastChannel(channelName);
  const ask = (request: Request) => channel?.postMessage(request);
  if (channel) {
    channel.onmessage = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      if (reply.type === "state") {
        state = reply.state;
        for (const listener of [...listeners]) listener();
        return;
      }
      const waiting = pending.get(reply.id);
      if (!waiting) return;
      pending.delete(reply.id);
      if (reply.error) waiting.reject(new Error(reply.error));
      else waiting.resolve();
    };
    ask({ type: "hello" });
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const agents: LocalAgents = {
    snapshot: () => state.agents,
    subscribe,
    refresh: async () => ask({ type: "refresh" }),
  };
  const activity: LocalAgentSource = {
    work: () => state.work,
    declined: () => state.declined,
    subscribeWork: subscribe,
    dismissError: (work) => ask({ type: "dismiss", work: keyOf(work) }),
    retry: (work) => ask({ type: "retry", work: keyOf(work) }),
    interrupt: (work) =>
      new Promise<void>((resolve, reject) => {
        if (!channel)
          return reject(new Error("The main window isn't reachable"));
        const id = crypto.randomUUID();
        pending.set(id, { resolve, reject });
        ask({ type: "interrupt", id, work: keyOf(work) });
      }),
  };
  return { agents, activity };
}
