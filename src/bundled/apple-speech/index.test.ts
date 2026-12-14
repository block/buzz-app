import { Context } from "@deepseek-ai/cordis";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SpeechService,
  type LocalSpeechEvents,
} from "../../features/speech/service";
import {
  appleSpeechProvider,
  offerAppleSpeech,
  type AppleSpeechEvent,
  type AppleSpeechNative,
} from ".";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function native(status = "ready") {
  let emit: (event: AppleSpeechEvent) => void = () => {};
  let started: (id: number) => void = () => {};
  const fake = {
    status: vi.fn(async () => status),
    start: vi.fn(
      (onEvent: (event: AppleSpeechEvent) => void) =>
        new Promise<number>((resolve) => {
          emit = onEvent;
          started = resolve;
        }),
    ),
    finish: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
  } satisfies AppleSpeechNative;
  return {
    fake,
    emit: (event: AppleSpeechEvent) => emit(event),
    started: (id: number) => started(id),
  };
}
function events() {
  return {
    onListening: vi.fn(),
    onText: vi.fn(),
    onEnd: vi.fn(),
    onError: vi.fn(),
  } satisfies LocalSpeechEvents;
}

it("relays native events and asks native to finish once it has the session", async () => {
  const n = native();
  const e = events();
  const session = appleSpeechProvider(n.fake).transcribe(e);
  // Stopped before native gave the session's id: sent once it does.
  session.finish();
  expect(n.fake.finish).not.toHaveBeenCalled();
  n.started(7);
  await vi.advanceTimersByTimeAsync(0);
  expect(n.fake.finish).toHaveBeenCalledWith(7);
  n.emit({ type: "listening" });
  n.emit({ type: "text", text: "Hi there.", settled: true });
  n.emit({ type: "ended" });
  expect(e.onListening).toHaveBeenCalledOnce();
  expect(e.onText).toHaveBeenCalledWith("Hi there.", true);
  expect(e.onEnd).toHaveBeenCalledOnce();

  const c = native();
  const cancelled = appleSpeechProvider(c.fake).transcribe(events());
  cancelled.finish();
  cancelled.cancel();
  c.started(8);
  await vi.advanceTimersByTimeAsync(0);
  expect(c.fake.cancel).toHaveBeenCalledWith(8);
  expect(c.fake.finish).not.toHaveBeenCalled();
});

it("names why on-device speech can't listen", () => {
  const n = native();
  const e = events();
  appleSpeechProvider(n.fake).transcribe(e);
  n.emit({ type: "failed", reason: "denied" });
  n.emit({ type: "failed", reason: "unsupported-locale" });
  n.emit({ type: "failed", reason: "anything else" });
  expect(e.onError.mock.calls).toEqual([
    ["denied"],
    ["unavailable", expect.stringMatching(/\S/)],
    ["service_error", expect.any(String)],
  ]);
});

/** The real speech service, with the plugin running with `available` as its
 * native side. */
async function offer(available: AppleSpeechNative | undefined) {
  const root = new Context();
  root.provide("pluginStatus", {
    isActive: () => true,
    subscribe: () => () => {},
  });
  const service = new SpeechService(root, {
    getItem: () => null,
    setItem() {},
    removeItem() {},
  } as unknown as Storage);
  const fiber = root
    .extend({ pluginOwner: { id: "buzz.apple-speech", revision: "bundled" } })
    .plugin((ctx) => offerAppleSpeech(ctx, available));
  await vi.advanceTimersByTimeAsync(0);
  await fiber.await();
  await vi.advanceTimersByTimeAsync(0);
  return {
    fiber,
    keys: () => service.providers().map((provider) => provider.key),
  };
}

/** The Apple provider keys offered once the plugin runs. */
const offered = async (available: AppleSpeechNative | undefined) =>
  (await offer(available)).keys();

it("offers the provider only where this Mac can listen", async () => {
  expect(await offered(native("ready").fake)).toEqual([
    "buzz.apple-speech/on-device",
  ]);
  expect(await offered(native("unavailable").fake)).toEqual([]);
  expect(await offered(native("unsupported-locale").fake)).toEqual([]);
  // Builds without native calls, such as the web, never offer it.
  expect(await offered(undefined)).toEqual([]);
});

it("tries the model download again later after it fails", async () => {
  const n = native();
  n.fake.status
    .mockResolvedValueOnce("download-failed")
    .mockResolvedValueOnce("download-failed");
  const { keys } = await offer(n.fake);
  expect(keys()).toEqual([]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(n.fake.status).toHaveBeenCalledTimes(2);
  // Each wait doubles.
  await vi.advanceTimersByTimeAsync(119_999);
  expect(n.fake.status).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(keys()).toEqual(["buzz.apple-speech/on-device"]);

  // Turning the plugin off stops the retries.
  const off = native("download-failed");
  const stopped = await offer(off.fake);
  await stopped.fiber.dispose();
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(off.fake.status).toHaveBeenCalledOnce();
});

it("waits at most 30 minutes between download tries", async () => {
  const n = native("download-failed");
  await offer(n.fake);
  // 1, 2, 4, 8, 16 minutes, then 30 from there on.
  const waits = [1, 2, 4, 8, 16, 30, 30].map((minutes) => minutes * 60_000);
  for (const [index, wait] of waits.entries()) {
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(n.fake.status).toHaveBeenCalledTimes(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(n.fake.status).toHaveBeenCalledTimes(index + 2);
  }
});
