import { useEffect, useState, type RefObject } from "react";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import {
  fetchVideoTranscript,
  formatTranscriptTimecode,
  startVideoTranscript,
  type VideoTranscriptResponse,
} from "./video-transcript";

export function VideoTranscriptDialog({
  open,
  onOpenChange,
  community,
  sha256,
  videoRef,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  community: string;
  sha256: string;
  videoRef?: RefObject<HTMLVideoElement | null> | undefined;
}) {
  const [transcript, setTranscript] = useState<VideoTranscriptResponse | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) {
      setTranscript(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    let started = false;
    const poll = async () => {
      setLoading(true);
      setError(null);
      try {
        const result = started
          ? await fetchVideoTranscript(community, sha256, controller.signal)
          : await startVideoTranscript(community, sha256, controller.signal);
        started = true;
        if (cancelled) return;
        setTranscript(result);
        setLoading(false);
        if (result.status === "pending" || result.status === "running") {
          window.setTimeout(() => {
            if (!cancelled) void poll();
          }, 2500);
        }
      } catch (caught) {
        if (cancelled || controller.signal.aborted) return;
        setLoading(false);
        setError(
          caught instanceof Error ? caught.message : "Transcript unavailable",
        );
      }
    };
    void poll();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, community, sha256]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Transcript"
      size="medium"
      height="stable"
      bodyLayout="flex"
    >
      <div className="min-h-0 flex-1 overflow-y-auto text-sm leading-relaxed">
        {loading && !transcript ? <p>Analyzing video…</p> : null}
        {error ? <p className="text-danger">{error}</p> : null}
        {transcript?.status === "pending" ||
        transcript?.status === "running" ? (
          <p>
            Transcription in progress
            {transcript.attempts > 0 ? ` (attempt ${transcript.attempts})` : ""}
            …
          </p>
        ) : null}
        {transcript?.status === "failed" ? (
          <p className="text-danger">
            {transcript.error ?? "Transcription failed"}
          </p>
        ) : null}
        {transcript?.status === "ready" ? (
          <div className="flex flex-col gap-3 whitespace-pre-wrap">
            {transcript.segments.length > 0
              ? transcript.segments.map((segment) => (
                  <button
                    key={`${segment.start}-${segment.end}-${segment.text.slice(0, 24)}`}
                    type="button"
                    className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-muted"
                    onClick={() => {
                      const video = videoRef?.current;
                      if (!video) return;
                      video.currentTime = segment.start;
                      void video.play();
                    }}
                  >
                    <span className="mr-2 font-mono text-xs opacity-60">
                      {formatTranscriptTimecode(segment.start)}
                    </span>
                    {segment.text}
                  </button>
                ))
              : (transcript.text ?? "No spoken content detected.")}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
