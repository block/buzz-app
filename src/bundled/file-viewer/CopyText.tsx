import { useEffect, useRef, useState } from "react";
import {
  isLatestClipboardWrite,
  noteClipboardWrite,
  writeClipboardPendingText,
} from "../../shared/clipboard";
import { CopyIcon } from "../../shared/design-system/icons";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { useToastNotification } from "../../shared/design-system/ui/Toast";

/** Text to copy. `missing` says what it leaves out, and `unreadable` is the
 * message to show when nothing could be read at all. */
export type CopiedText =
  | string
  | Readonly<{ text: string; missing?: string; unreadable?: string }>;

type Read = Exclude<CopiedText, string>;

const asRead = (given: CopiedText): Read =>
  typeof given === "string" ? { text: given } : given;

function claim(text: string, superseded: boolean): string {
  if (superseded) throw new Error("Copy was superseded");
  if (!/\S/.test(text)) throw new Error("No text to copy");
  return text;
}

function copiedNotice(
  { text, missing }: Read,
  limit: number | undefined,
): [message: string, kind: "info" | "success"] {
  const copied =
    limit !== undefined && text.length >= limit
      ? `Copied the first ${limit.toLocaleString()} characters to clipboard`
      : "Copied text to clipboard";
  return missing ? [`${copied}. ${missing}`, "info"] : [copied, "success"];
}

/** Copies the text `read` gives, read only when pressed: a PDF's text is read
 * from its pages then. The clipboard is claimed in the click, with the text to
 * follow, so a slow read still counts as the user's gesture. Idle, then busy
 * until the copy settles; leaving the file stops a read in progress, and
 * nothing is reported for it. A copy the user makes meanwhile is never
 * replaced by the late text. */
export function CopyText({
  read,
  limit,
}: {
  read(signal: AbortSignal): CopiedText | Promise<CopiedText>;
  /** The most characters `read` gives; text that long says it was cut. */
  limit?: number;
}) {
  const notify = useToastNotification();
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const reportFailure = (copied: Read | undefined, superseded: boolean) => {
    if (copied && !/\S/.test(copied.text))
      return copied.unreadable
        ? notify(copied.unreadable, "error")
        : notify("No text to copy", "info");
    if (!copied || !superseded) notify("Failed to copy text", "error");
  };
  const copy = async () => {
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    const request = noteClipboardWrite();
    const source = Promise.resolve()
      .then(() => read(controller.signal))
      .then(asRead);
    const written = writeClipboardPendingText(
      source.then(({ text }) =>
        claim(
          text,
          controller.signal.aborted || !isLatestClipboardWrite(request),
        ),
      ),
      request,
    );
    const [wrote, given] = await Promise.allSettled([written, source]);
    if (controller.signal.aborted) return;
    setBusy(false);
    const copied = given.status === "fulfilled" ? given.value : undefined;
    if (wrote.status === "fulfilled" && copied)
      notify(...copiedNotice(copied, limit));
    else reportFailure(copied, !isLatestClipboardWrite(request));
  };
  return (
    <IconButton
      aria-label="Copy text"
      icon={<CopyIcon />}
      disabled={busy}
      onClick={() => void copy()}
    />
  );
}
