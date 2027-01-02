import { recordEarlyAudio } from "../../src/features/speech/early-audio";

declare global {
  interface Window {
    /** Records `ms` of a tone, then takes the recording as dictation does
     * when it is stopped before the call connects: taken, then the
     * microphone stopped, then the call opening later. Gives the appends. */
    earlyAudioTest(ms: number): Promise<number>;
  }
}

window.earlyAudioTest = async (ms) => {
  const context = new AudioContext();
  await context.resume();
  const tone = context.createOscillator();
  const destination = context.createMediaStreamDestination();
  tone.connect(destination);
  tone.start();
  const recording = recordEarlyAudio(destination.stream);
  if (!recording) throw new Error("This engine can't record early audio");
  await new Promise((resolve) => setTimeout(resolve, ms));
  const taking = recording.take();
  for (const track of destination.stream.getTracks()) track.stop();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const appends = await Promise.all([taking, recording.take()]);
  tone.stop();
  await context.close();
  if (appends[0] !== appends[1]) throw new Error("take() gave other events");
  return appends[0].length;
};
