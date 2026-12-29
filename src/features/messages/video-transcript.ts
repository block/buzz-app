/** Helpers for Slack-like video transcripts fetched from the relay. */

import { invoke } from "@tauri-apps/api/core";

const MEDIA_SHA_RE = /\/media\/([\da-f]{64})(?:\.|\/|$)/i;

export type VideoTranscriptStatus =
  | "pending"
  | "running"
  | "ready"
  | "failed";

export type VideoTranscriptSegment = {
  start: number;
  end: number;
  text: string;
};

export type VideoTranscriptResponse = {
  sha256: string;
  status: VideoTranscriptStatus;
  text: string | null;
  segments: VideoTranscriptSegment[];
  error: string | null;
  attempts: number;
  updated_at: number | null;
  vtt_url: string | null;
};

/** Extract the content hash from a relay `/media/{sha}…` URL. */
export function mediaShaFromUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  const match = MEDIA_SHA_RE.exec(url);
  return match?.[1]?.toLowerCase() ?? null;
}

/** HTTPS community origin from a relay media URL. */
export function communityOriginFromMediaUrl(
  url: string | undefined | null,
): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function nativeResponse(result: {
  status: number;
  headers: Record<string, string>;
  body: string;
}): Response {
  return new Response(
    [204, 205, 304].includes(result.status) ? null : result.body,
    { status: result.status, headers: result.headers },
  );
}

async function relayTranscript(
  community: string,
  sha256: string,
  start: boolean,
  signal?: AbortSignal,
): Promise<VideoTranscriptResponse> {
  signal?.throwIfAborted();
  const result = await invoke<{
    status: number;
    headers: Record<string, string>;
    body: string;
  }>("relay_transcript", { community, sha256, start });
  signal?.throwIfAborted();
  const response = nativeResponse(result);
  if (response.status === 503) {
    throw new Error("Video transcription is not enabled on this relay");
  }
  if (!response.ok) {
    throw new Error(
      start
        ? `Transcript start failed (${response.status})`
        : `Transcript fetch failed (${response.status})`,
    );
  }
  return (await response.json()) as VideoTranscriptResponse;
}

/** Start or retry Whisper STT for this video. */
export function startVideoTranscript(
  community: string,
  sha256: string,
  signal?: AbortSignal,
): Promise<VideoTranscriptResponse> {
  return relayTranscript(community, sha256, true, signal);
}

/** Poll the durable transcript record. */
export function fetchVideoTranscript(
  community: string,
  sha256: string,
  signal?: AbortSignal,
): Promise<VideoTranscriptResponse> {
  return relayTranscript(community, sha256, false, signal);
}

export function formatTranscriptTimecode(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}
