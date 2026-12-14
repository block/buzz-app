// One listen with a provider that transcribes on this device, such as
// Apple's on-device speech on a Mac. The provider opens the microphone and
// reports text itself, with no call to answer. Pauses, the end after a long
// pause or `stop`, and failures follow the same rules as a hosted listen, so
// callers can't tell them apart.
import {
  END_MS,
  SILENCE_MS,
  SPEECH_FAILURES,
  isCallSeconds,
  pauseMsFor,
  speechMessage,
  type ListenOptions,
  type Listening,
  type SpeechFailure,
} from "./listen";

/** What a local provider reports: `onListening` once the microphone is open,
 * text while words come, then `onEnd` or `onError`, once. */
export type LocalSpeechEvents = Readonly<{
  onListening(): void;
  /** The segment in progress, replacing its earlier text, or, `settled`, its
   * final text; the next text starts a new segment. */
  onText(text: string, settled: boolean): void;
  /** Every word is in. */
  onEnd(): void;
  onError(failure: SpeechFailure, message?: string): void;
}>;

/** A local provider's session. `finish` stops the microphone and reports the
 * last words, then `onEnd`; `cancel` drops them. */
export type LocalSpeechSession = Readonly<{
  finish(): void;
  cancel(): void;
}>;

export type Transcribe = (events: LocalSpeechEvents) => LocalSpeechSession;

/** How long a stop waits for the last words before reporting what it has. A
 * local model settles its last phrase in well under this. */
const FINAL_MS = 3_000;
/** How long a provider may take to open the microphone, long enough for the
 * microphone prompt. A provider gets its model ready before it reports
 * `ready`, not here. */
const START_MS = 30_000;
/** The cap on a listen whose caller sets none, so a forgotten microphone
 * still stops. */
const MAX_SECONDS = 30;

/** A provider in plain JavaScript can return anything, such as a Promise from
 * an `async transcribe`; only `{ finish, cancel }` is a session. */
const isSession = (value: unknown): value is LocalSpeechSession =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as LocalSpeechSession).finish === "function" &&
  typeof (value as LocalSpeechSession).cancel === "function";

/** Cancels the session a Promise resolves with, so its microphone stops. */
const cancelLate = (value: unknown) => {
  if (!(value instanceof Promise)) return;
  value.then(
    (late: unknown) => {
      if (isSession(late)) late.cancel();
    },
    () => {},
  );
};

/** A failure the host knows, with a message only when it's text to show. */
const failureOf = (
  failure: unknown,
  message: unknown,
): [SpeechFailure, string] => {
  const reason =
    SPEECH_FAILURES.find((name) => name === failure) ?? "invalid_response";
  const shown =
    reason === failure && typeof message === "string" ? message.trim() : "";
  return [reason, shown || speechMessage(reason)];
};

export function listenLocal(
  options: ListenOptions,
  transcribe: Transcribe,
): Listening {
  const pauseMs = pauseMsFor(options.delay);
  const maxSeconds = isCallSeconds(options.maxSeconds)
    ? options.maxSeconds
    : MAX_SECONDS;
  /** Settled segments, then the one in progress. */
  const segments: string[] = [];
  let partial = "";
  let text = "";
  let listening = false;
  let ending = false;
  let ended = false;
  let paused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  /** The provider can't report again. */
  let over = false;

  const wait = (ms: number, then: () => void) => {
    clearTimeout(timer);
    timer = setTimeout(then, ms);
  };
  const close = (report: boolean) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    clearTimeout(pause);
    clearTimeout(cap);
    if (!over) {
      over = true;
      try {
        session.cancel();
      } catch {
        // It's over either way.
      }
    }
    options.onState?.("idle");
    if (report && text) options.onEnd(text);
  };
  const end = () => {
    if (ended || ending) return;
    ending = true;
    clearTimeout(pause);
    clearTimeout(cap);
    if (over) return close(true);
    try {
      session.finish();
    } catch {
      // It can't report the last words: end with what it has, and still ask
      // it to cancel so its microphone stops.
      return close(true);
    }
    wait(FINAL_MS, () => close(true));
  };
  const heard = (settling: boolean) => {
    const next = [...segments, partial].filter(Boolean).join(" ");
    if (next === text) return;
    text = next;
    options.onText(text);
    if (ending || ended) return;
    // The segment in progress settling after its pause is the same pause; a
    // new segment is new speech.
    if (settling && paused) return options.onPause?.(text);
    paused = false;
    clearTimeout(pause);
    pause = setTimeout(() => {
      paused = true;
      options.onPause?.(text);
    }, pauseMs);
    wait(END_MS, end);
  };

  options.onState?.("starting");
  let session: LocalSpeechSession = { finish() {}, cancel() {} };
  // The caller's cap and the silence wait start with the microphone, so this
  // ends a provider that never opens it.
  wait(START_MS, () => {
    options.onError?.("timeout", "Speech to text took too long to start.");
    close(false);
  });
  const events: LocalSpeechEvents = {
    onListening() {
      if (ended || listening) return;
      listening = true;
      options.onState?.("listening");
      if (ending) return;
      if (!text) wait(SILENCE_MS, end);
      // No call to bill, but a cap still stops a forgotten microphone.
      options.onCallLimit?.(maxSeconds);
      cap = setTimeout(end, maxSeconds * 1_000);
    },
    onText(next, settled) {
      if (ended || typeof next !== "string") return;
      const words = next.trim();
      const settling = settled && partial !== "";
      if (settled) {
        if (words) segments.push(words);
        partial = "";
      } else partial = words;
      heard(settling);
    },
    onEnd() {
      over = true;
      close(true);
    },
    onError(failure, message) {
      over = true;
      if (ended) return;
      options.onError?.(...failureOf(failure, message));
      close(false);
    },
  };
  // Like any other failure, after the caller has its handle.
  const fail = () => {
    over = true;
    queueMicrotask(() => {
      if (ended) return;
      options.onError?.("service_error", speechMessage("service_error"));
      close(false);
    });
  };
  try {
    const started: unknown = transcribe(events);
    if (isSession(started)) session = started;
    else {
      cancelLate(started);
      fail();
    }
  } catch {
    fail();
  }

  return { stop: end, cancel: () => close(false) };
}
