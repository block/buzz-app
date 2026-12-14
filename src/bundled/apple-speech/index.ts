// Apple's on-device speech as a speech provider on macOS 26+. Native code
// (`src-tauri/src/speech/apple.rs`) opens the default microphone and runs
// Apple's SpeechAnalyzer in the app, so audio never leaves the Mac. It is
// offered in Settings > Speech to text only where it can listen, and there it
// is the default until the user chooses another provider.
import type { Context } from "@deepseek-ai/cordis";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { PluginModule } from "../../plugins/api";
import type {
  LocalSpeechEvents,
  LocalSpeechProvider,
} from "../../features/speech/service";

/** What native code reports for one session, as `apple.rs` sends it. */
export type AppleSpeechEvent =
  | Readonly<{ type: "listening" }>
  | Readonly<{ type: "text"; text: string; settled: boolean }>
  | Readonly<{ type: "ended" }>
  | Readonly<{ type: "failed"; reason: string }>;

export type AppleSpeechNative = Readonly<{
  /** `ready` once the language's model is installed, which it downloads
   * first if needed; `download-failed`, `unavailable` or
   * `unsupported-locale`. */
  status(): Promise<string>;
  /** Starts a session and gives its id. */
  start(onEvent: (event: AppleSpeechEvent) => void): Promise<number>;
  finish(id: number): Promise<unknown>;
  cancel(id: number): Promise<unknown>;
}>;

export const nativeAppleSpeech = (): AppleSpeechNative | undefined =>
  isTauri()
    ? {
        status: () => invoke<string>("apple_speech_status"),
        start: (onEvent) =>
          invoke<number>("apple_speech_start", {
            events: new Channel<AppleSpeechEvent>(onEvent),
          }),
        finish: (id) => invoke("apple_speech_finish", { id }),
        cancel: (id) => invoke("apple_speech_cancel", { id }),
      }
    : undefined;

const FAILURES: Readonly<
  Record<string, Parameters<LocalSpeechEvents["onError"]>>
> = {
  denied: ["denied"],
  unavailable: [
    "unavailable",
    "On-device speech to text needs macOS 26 or later.",
  ],
  "unsupported-locale": [
    "unavailable",
    "On-device speech to text doesn’t support your Mac’s language yet.",
  ],
};

export function appleSpeechProvider(
  native: AppleSpeechNative,
): LocalSpeechProvider {
  return {
    id: "on-device",
    label: "Apple (on-device)",
    description: "Transcribe on this Mac. Audio never leaves it.",
    status: () => "ready",
    subscribe: () => () => {},
    // First in Settings, as the default.
    order: -10,
    transcribe(events) {
      let id: number | undefined;
      /** Asked for before native gave the session's id. */
      let asked: "finish" | "cancel" | undefined;
      const quietly = (call: Promise<unknown>) => void call.catch(() => {});
      native
        .start((event) => {
          if (event.type === "listening") events.onListening();
          else if (event.type === "text")
            events.onText(event.text, event.settled);
          else if (event.type === "ended") events.onEnd();
          else
            events.onError(
              ...(FAILURES[event.reason] ?? [
                "service_error",
                "On-device speech to text stopped.",
              ]),
            );
        })
        .then(
          (started) => {
            id = started;
            if (asked) quietly(native[asked](started));
          },
          () =>
            events.onError(
              "service_error",
              "On-device speech to text stopped.",
            ),
        );
      const ask = (request: "finish" | "cancel") => {
        if (id !== undefined) return quietly(native[request](id));
        // A cancel overrides a finish that hasn't reached native.
        if (!asked || request === "cancel") asked = request;
      };
      return { finish: () => ask("finish"), cancel: () => ask("cancel") };
    },
  };
}

/** After a failed model download, the next check waits this long, doubling
 * each time up to `RETRY_MAX_MS`. */
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;

/** Offers the provider once native says this Mac can listen, with its model
 * installed. Until then the default is the next provider, such as Builderlab. */
export function offerAppleSpeech(
  ctx: Context,
  native: AppleSpeechNative | undefined = nativeAppleSpeech(),
) {
  if (!native) return;
  let active = true;
  let retry: ReturnType<typeof setTimeout> | undefined;
  ctx.effect(() => () => {
    active = false;
    clearTimeout(retry);
  });
  const check = (nextWaitMs: number) =>
    void native.status().then(
      (status) => {
        if (!active) return;
        if (status === "ready")
          ctx.speech.registerProvider(appleSpeechProvider(native));
        // A download can fail for a while, such as offline. The macOS
        // version and the Mac's language don't change while Buzz runs.
        else if (status === "download-failed")
          retry = setTimeout(
            () => check(Math.min(nextWaitMs * 2, RETRY_MAX_MS)),
            nextWaitMs,
          );
      },
      () => {},
    );
  check(RETRY_FIRST_MS);
}

export const inject = ["speech"];
export const apply: PluginModule["apply"] = (ctx) => offerAppleSpeech(ctx);
