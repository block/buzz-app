import { useEffect, useState } from "react";
import { useChannelReference } from "../conversation/channel-reference";
import { linkedMessage } from "../conversation/linked-message";
import type { RelaySession } from "../relay/session";
import type { ChannelMessage } from "../relay/contracts";

type Answer = { row?: ChannelMessage; stopped: boolean };
// A card's settled answer outlives the card, so revisiting a channel or
// recycling its row draws the card at its final height instead of growing
// when "View original" arrives. The remount still reads again.
const answers = new WeakMap<RelaySession, Map<string, Answer>>();
const rememberedAnswers = 512;
function remember(session: RelaySession, key: string, answer: Answer) {
  let known = answers.get(session);
  if (!known) {
    known = new Map();
    answers.set(session, known);
  }
  known.delete(key);
  known.set(key, answer);
  for (const oldest of known.keys()) {
    if (known.size <= rememberedAnswers) break;
    known.delete(oldest);
  }
}

// A timeline can contain many forwards. Only four finite source checks may
// own session readers at once; the active dialog keeps its own live reader.
const queues = new WeakMap<
  RelaySession,
  { running: number; waiting: Set<() => void> }
>();
function enqueue(
  session: RelaySession,
  start: (done: () => void) => () => void,
) {
  let queue = queues.get(session);
  if (!queue) {
    queue = { running: 0, waiting: new Set() };
    queues.set(session, queue);
  }
  const state = queue;
  let stop: (() => void) | undefined;
  let released = false;
  const pump = () => {
    for (const next of state.waiting) {
      if (state.running >= 4) break;
      state.waiting.delete(next);
      next();
    }
  };
  const done = () => {
    if (released) return;
    released = true;
    queueMicrotask(() => {
      stop?.();
      state.running--;
      pump();
    });
  };
  const run = () => {
    state.running++;
    stop = start(done);
  };
  state.waiting.add(run);
  queueMicrotask(pump);
  return () => {
    if (state.waiting.delete(run)) return;
    stop?.();
    done();
  };
}

/** The session owns authorization and reconciled edits; no raw-event fallback. */
export function useForwardSource(
  session: RelaySession | undefined,
  channelId: string,
  id: string,
  active = true,
  live = false,
) {
  const reference = useChannelReference(
    active ? session?.channels : undefined,
    channelId,
  );
  const readable =
    active && reference.state === "found" && reference.readable !== false;
  const key = `${channelId}:${id}`;
  const [result, setResult] = useState<Answer & { key: string }>();
  useEffect(() => {
    if (!session || !readable) return;
    const start = (done: () => void) => {
      let disposed = false;
      try {
        const view = session.thread(channelId, id, {
          exact: true,
          priority: "background",
        });
        const update = () => {
          if (disposed) return;
          const state = linkedMessage(view.snapshot(), id);
          const answer: Answer = {
            ...(state.ready && state.message ? { row: state.message } : {}),
            stopped: state.stopped,
          };
          if (!live) {
            // Loading says nothing new, and would hide a remembered answer.
            if (!state.ready && !state.stopped) return;
            remember(session, key, answer);
            done();
          }
          setResult({ key, ...answer });
        };
        const unsubscribe = view.subscribe(update);
        update();
        void view.refresh();
        return () => {
          if (disposed) return;
          disposed = true;
          unsubscribe();
          view.dispose();
        };
      } catch {
        setResult({ key, stopped: true });
        done();
        return () => {};
      }
    };
    return live ? start(() => {}) : enqueue(session, start);
  }, [session, readable, channelId, id, key, live]);
  const answer =
    result?.key === key
      ? result
      : !live && session
        ? answers.get(session)?.get(key)
        : undefined;
  return {
    reference,
    row: readable ? answer?.row : undefined,
    unavailable:
      reference.state === "withheld" ||
      (reference.state === "found" &&
        reference.readable === false &&
        reference.answered === true) ||
      (readable && !!answer?.stopped),
  };
}
