import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  speechMessage,
  type ListenOptions,
  type SpeechFailure,
} from "./listen";
import { listenLocal, type LocalSpeechEvents } from "./local";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function local(extra: Partial<ListenOptions> = {}) {
  const onText = vi.fn();
  const onPause = vi.fn();
  const onEnd = vi.fn();
  const onError = vi.fn();
  const onState = vi.fn();
  const onCallLimit = vi.fn();
  const finish = vi.fn();
  const cancel = vi.fn();
  let events!: LocalSpeechEvents;
  const listening = listenLocal(
    { onText, onPause, onEnd, onError, onState, onCallLimit, ...extra },
    (given) => {
      events = given;
      return { finish, cancel };
    },
  );
  return {
    listening,
    events,
    onText,
    onPause,
    onEnd,
    onError,
    onState,
    onCallLimit,
    finish,
    cancel,
  };
}

it("joins settled segments with the one in progress, pauses, and reports the last words after stop", () => {
  const r = local();
  expect(r.onState.mock.calls).toEqual([["starting"]]);
  r.events.onListening();
  expect(r.onState).toHaveBeenLastCalledWith("listening");
  r.events.onText("the yel", false);
  r.events.onText("The yellow bicycle.", true);
  r.events.onText("  Save it ", false);
  expect(r.onText.mock.calls.map(([text]) => text)).toEqual([
    "the yel",
    "The yellow bicycle.",
    "The yellow bicycle. Save it",
  ]);
  vi.advanceTimersByTime(800);
  expect(r.onPause).toHaveBeenLastCalledWith("The yellow bicycle. Save it");

  r.listening.stop();
  expect(r.finish).toHaveBeenCalledOnce();
  // Words settling after stop still count; the end waits for them.
  r.events.onText("Save it too.", true);
  expect(r.onEnd).not.toHaveBeenCalled();
  r.events.onEnd();
  expect(r.onEnd.mock.calls).toEqual([["The yellow bicycle. Save it too."]]);
  expect(r.onState).toHaveBeenLastCalledWith("idle");
  expect(r.cancel).not.toHaveBeenCalled();
});

it("waits longer for a pause with a high or xhigh delay", () => {
  for (const delay of ["high", "xhigh"] as const) {
    const r = local({ delay });
    r.events.onListening();
    r.events.onText("Open", false);
    // A gap in the words this long is not a pause yet.
    vi.advanceTimersByTime(1_599);
    expect(r.onPause).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(r.onPause.mock.calls).toEqual([["Open"]]);
  }

  // A shorter delay keeps the short pause.
  const r = local({ delay: "medium" });
  r.events.onListening();
  r.events.onText("Open", false);
  vi.advanceTimersByTime(800);
  expect(r.onPause.mock.calls).toEqual([["Open"]]);
});

it("ends after a long pause, gives up waiting for the last words, and ends silence without reporting", () => {
  const r = local();
  r.events.onListening();
  r.events.onText("Hello", false);
  vi.advanceTimersByTime(3_000);
  expect(r.finish).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(3_000);
  expect(r.onEnd.mock.calls).toEqual([["Hello"]]);
  expect(r.cancel).toHaveBeenCalledOnce();

  const quiet = local();
  quiet.events.onListening();
  vi.advanceTimersByTime(8_000);
  expect(quiet.finish).toHaveBeenCalledOnce();
  quiet.events.onEnd();
  expect(quiet.onEnd).not.toHaveBeenCalled();
  expect(quiet.onState).toHaveBeenLastCalledWith("idle");
});

it("keeps listening while new segments arrive settled after a pause", () => {
  const r = local();
  r.events.onListening();
  r.events.onText("One.", true);
  vi.advanceTimersByTime(1_000);
  r.events.onText("Two.", true);
  vi.advanceTimersByTime(1_000);
  r.events.onText("Three.", true);
  vi.advanceTimersByTime(1_000);
  expect(r.finish).not.toHaveBeenCalled();
  expect(r.onPause).toHaveBeenLastCalledWith("One. Two. Three.");
  vi.advanceTimersByTime(2_000);
  expect(r.finish).toHaveBeenCalledOnce();
});

it("cancels without reporting, and reports a failure once", () => {
  const r = local();
  r.events.onListening();
  r.events.onText("Never mind", false);
  r.listening.cancel();
  expect(r.cancel).toHaveBeenCalledOnce();
  r.events.onEnd();
  expect(r.onEnd).not.toHaveBeenCalled();

  const failed = local();
  failed.events.onError("denied");
  failed.events.onEnd();
  expect(failed.onError.mock.calls).toEqual([
    ["denied", speechMessage("denied")],
  ]);
  expect(failed.onEnd).not.toHaveBeenCalled();
  expect(failed.cancel).not.toHaveBeenCalled();
  expect(failed.onState).toHaveBeenLastCalledWith("idle");
});

it("reports a provider that throws as a failure, after returning", async () => {
  const onError = vi.fn();
  const onState = vi.fn();
  const listening = listenLocal(
    { onText() {}, onEnd() {}, onError, onState },
    () => {
      throw new Error("no microphone");
    },
  );
  expect(onError).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(onError.mock.calls).toEqual([["service_error", expect.any(String)]]);
  expect(onState).toHaveBeenLastCalledWith("idle");
  listening.stop();
  listening.cancel();
  expect(onError).toHaveBeenCalledOnce();
});

it("ends a listen whose provider throws while it stops", () => {
  const broken = () => {
    throw new Error("gone");
  };
  for (const stop of ["stop", "cancel"] as const) {
    const onEnd = vi.fn();
    const onState = vi.fn();
    const listening = listenLocal({ onText() {}, onEnd, onState }, (events) => {
      events.onListening();
      events.onText("Last words.", false);
      return { finish: broken, cancel: broken };
    });
    listening[stop]();
    expect(onState).toHaveBeenLastCalledWith("idle");
    expect(onEnd.mock.calls).toEqual(stop === "stop" ? [["Last words."]] : []);
  }
});

it("still cancels a provider whose finish throws", () => {
  const cancel = vi.fn();
  const onState = vi.fn();
  const listening = listenLocal({ onText() {}, onEnd() {}, onState }, () => ({
    finish() {
      throw new Error("gone");
    },
    cancel,
  }));
  listening.stop();
  expect(cancel).toHaveBeenCalledOnce();
  expect(onState).toHaveBeenLastCalledWith("idle");
});

it("gives up on a provider that never opens the microphone", () => {
  const r = local({ maxSeconds: 60 });
  vi.advanceTimersByTime(29_999);
  expect(r.onError).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(r.onError.mock.calls).toEqual([
    ["timeout", expect.stringMatching(/\S/)],
  ]);
  expect(r.cancel).toHaveBeenCalledOnce();
  expect(r.onState).toHaveBeenLastCalledWith("idle");
  // A microphone that opens in time listens on past it.
  const late = local();
  vi.advanceTimersByTime(29_000);
  late.events.onListening();
  late.events.onText("Still here", false);
  vi.advanceTimersByTime(2_000);
  expect(late.onError).not.toHaveBeenCalled();
  expect(late.onState).toHaveBeenLastCalledWith("listening");
});

it("caps a listen at 30 seconds when the caller sets no cap", () => {
  const r = local();
  r.events.onListening();
  expect(r.onCallLimit).toHaveBeenCalledWith(30);
  for (let second = 0; second < 30; second++) {
    expect(r.finish).not.toHaveBeenCalled();
    r.events.onText(`word ${second}`, true);
    vi.advanceTimersByTime(1_000);
  }
  expect(r.finish).toHaveBeenCalledOnce();
});

it("fails an async provider and still stops its microphone", async () => {
  const cancel = vi.fn();
  const onError = vi.fn();
  const onState = vi.fn();
  const transcribe = async () => ({ finish() {}, cancel });
  listenLocal(
    { onText() {}, onEnd() {}, onError, onState },
    transcribe as never,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(onError.mock.calls).toEqual([["service_error", expect.any(String)]]);
  expect(onState).toHaveBeenLastCalledWith("idle");
  expect(cancel).toHaveBeenCalledOnce();
});

it("shows a known failure, with the provider's message only when it's text", () => {
  // The host's own message for a failure, whatever its wording.
  const own = (failure: SpeechFailure) => speechMessage(failure);
  const cases: [unknown, unknown, SpeechFailure, string][] = [
    [
      "rate_limited",
      "Try again in a minute.",
      "rate_limited",
      "Try again in a minute.",
    ],
    ["rate_limited", "  ", "rate_limited", own("rate_limited")],
    ["denied", new Error("nope"), "denied", own("denied")],
    ["exploded", "Boom", "invalid_response", own("invalid_response")],
    [undefined, undefined, "invalid_response", own("invalid_response")],
  ];
  for (const [failure, message, reason, shown] of cases) {
    const r = local();
    r.events.onError(failure as never, message as never);
    expect(r.onError.mock.calls).toEqual([[reason, shown]]);
  }
});

it("keeps the caller's cap on a forgotten microphone", () => {
  const r = local({ maxSeconds: 60 });
  r.events.onListening();
  expect(r.onCallLimit).toHaveBeenCalledWith(60);
  for (let second = 0; second < 60; second++) {
    r.events.onText(`word ${second}`, true);
    vi.advanceTimersByTime(1_000);
  }
  expect(r.finish).toHaveBeenCalledOnce();
});
