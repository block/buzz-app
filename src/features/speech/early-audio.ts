// Speech said before the call connects. The microphone opens in tens of
// milliseconds, but the call takes most of a second to connect, and audio from
// before then never reaches the provider. So the microphone is recorded from
// the moment it opens, and once the call's data channel opens the recording
// goes first, as Realtime `input_audio_buffer.append` events, before the live
// microphone is attached. Recording and decoding open no output device, so
// macOS plays no click.

/** Realtime input audio: mono 16-bit PCM at 24 kHz. */
const SAMPLE_RATE = 24_000;
/** Audio per append event, 100 ms, far below the event size limit. */
const CHUNK_BYTES = (SAMPLE_RATE / 10) * 2;
/** WebKit can fire `stop` before the last `dataavailable`, so taking the
 * recording waits for the data, at most this long. */
const DATA_MS = 250;
/** Containers the recorder may use, in order of preference. */
const TYPES = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"];

export type EarlyAudio = Readonly<{
  /** Stops recording and gives the append events for what was heard. None
   * when nothing was recorded or it can't be decoded. Call it before the
   * microphone stops: WebKit drops the recording when the track ends first.
   * Later calls give the same events. */
  take(): Promise<string[]>;
  /** Stops recording and drops it. */
  stop(): void;
}>;

/** Starts recording `stream`, or gives undefined when this device can't. */
export function recordEarlyAudio(stream: MediaStream): EarlyAudio | undefined {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof OfflineAudioContext === "undefined"
  )
    return undefined;
  const chunks: Blob[] = [];
  let recorder: MediaRecorder;
  /** Without a timeslice the recorder gives its data once, when it stops,
   * whether `stop` or the microphone ending stopped it. */
  let recorded!: Promise<void>;
  try {
    const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    recorded = new Promise((resolve) =>
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) chunks.push(event.data);
        resolve();
      }),
    );
    recorder.start();
  } catch {
    return undefined;
  }
  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  const take = async () => {
    stop();
    await Promise.race([
      recorded,
      new Promise((resolve) => setTimeout(resolve, DATA_MS)),
    ]);
    if (chunks.length === 0) return [];
    try {
      const blob = new Blob(chunks, { type: recorder.mimeType });
      chunks.length = 0;
      // An offline context decodes without opening an output device.
      const audio = await new OfflineAudioContext(
        1,
        1,
        SAMPLE_RATE,
      ).decodeAudioData(await blob.arrayBuffer());
      return appendEvents(pcm16(audio));
    } catch {
      return [];
    }
  };
  let taken: Promise<string[]> | undefined;
  return {
    take() {
      taken ??= take();
      return taken;
    },
    stop() {
      chunks.length = 0;
      stop();
    },
  };
}

/** Mono 16-bit little-endian PCM: the average of the channels, clamped. */
function pcm16(audio: AudioBuffer) {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) =>
    audio.getChannelData(index),
  );
  const bytes = new DataView(new ArrayBuffer(audio.length * 2));
  for (let index = 0; index < audio.length; index++) {
    let sum = 0;
    for (const channel of channels) sum += channel[index] ?? 0;
    const sample = Math.max(-1, Math.min(1, sum / (channels.length || 1)));
    bytes.setInt16(index * 2, Math.round(sample * 0x7fff), true);
  }
  return new Uint8Array(bytes.buffer);
}

function appendEvents(pcm: Uint8Array) {
  const events: string[] = [];
  for (let start = 0; start < pcm.length; start += CHUNK_BYTES) {
    const chunk = pcm.subarray(start, start + CHUNK_BYTES);
    events.push(
      JSON.stringify({
        type: "input_audio_buffer.append",
        audio: btoa(String.fromCharCode(...chunk)),
      }),
    );
  }
  return events;
}
