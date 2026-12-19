import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { MenuIcon, MenuItem } from "../../shared/design-system/ui/Menu";
import {
  useToastDismiss,
  useToastNotification,
} from "../../shared/design-system/ui/Toast";
import {
  ArrowsClockwiseIcon,
  CheckIcon,
  DownloadIcon,
} from "../../shared/design-system/icons";
import { useNativeDownload } from "./use-native-download";
import { downloadNativeMedia } from "./native-download";
import { isNativeMediaSource } from "./attachment-source";
import type { Attachment } from "../relay/contracts";

const FAILURE_DURATION = 6000;
const SAVED = msg`Saved to Downloads`;
const FAILED = msg`Couldn’t download. Try again.`;
// Caller-supplied kind words are display data, localized separately.
const KIND_WORDS = {
  image: msg`image`,
  audio: msg`audio`,
  video: msg`video`,
  "voice note": msg`voice note`,
} as const;

export function MediaDownloadAction({
  source,
  name = "",
  kind,
  compact = false,
  savedDuration = 4000,
  onFeedbackVisible,
}: {
  source: string;
  name?: string | undefined;
  kind: string;
  compact?: boolean;
  savedDuration?: number;
  onFeedbackVisible?: ((visible: boolean) => void) | undefined;
}) {
  if (!isNativeMediaSource(source)) return null;
  return (
    <NativeMediaDownload
      key={JSON.stringify([source, name, kind])}
      source={source}
      name={name}
      kind={kind}
      compact={compact}
      savedDuration={savedDuration}
      onFeedbackVisible={onFeedbackVisible}
    />
  );
}

function NativeMediaDownload({
  source,
  name,
  kind,
  compact,
  savedDuration,
  onFeedbackVisible,
}: {
  source: string;
  name: string;
  kind: string;
  compact: boolean;
  savedDuration: number;
  onFeedbackVisible?: ((visible: boolean) => void) | undefined;
}) {
  const { t } = useLingui();
  const kindDescriptor = KIND_WORDS[kind as keyof typeof KIND_WORDS];
  const kindWord = kindDescriptor ? t(kindDescriptor) : kind;
  const { state, download } = useNativeDownload(source, name, savedDuration);
  // The failure notice expires like the copy error; the retry icon remains.
  const [failureExpired, setFailureExpired] = useState(false);
  const failureShown = state === "failed" && !failureExpired;
  useEffect(() => {
    if (!failureShown) return;
    const timer = setTimeout(() => setFailureExpired(true), FAILURE_DURATION);
    return () => clearTimeout(timer);
  }, [failureShown]);
  const feedbackVisible =
    state === "pending" || state === "saved" || failureShown;
  useEffect(() => {
    onFeedbackVisible?.(feedbackVisible);
    return () => onFeedbackVisible?.(false);
  }, [feedbackVisible, onFeedbackVisible]);
  return (
    <>
      <IconButton
        hint="familiar"
        size="sm"
        type="button"
        aria-label={
          state === "failed"
            ? t`Retry download ${kindWord}`
            : t`Download ${kindWord}`
        }
        title={
          state === "failed"
            ? t`Retry download ${kindWord}`
            : t`Download ${kindWord}`
        }
        loading={state === "pending"}
        onClick={() => {
          setFailureExpired(false);
          void download();
        }}
        icon={
          state === "failed" ? (
            <ArrowsClockwiseIcon size={17} aria-hidden="true" />
          ) : state === "saved" ? (
            <CheckIcon size={17} aria-hidden="true" />
          ) : (
            <DownloadIcon size={17} aria-hidden="true" />
          )
        }
      />
      {/* Stays mounted so screen readers announce the first change. */}
      <span
        data-download-feedback={feedbackVisible ? "" : undefined}
        role={failureShown ? "alert" : "status"}
        className={feedbackVisible ? undefined : "sr-only"}
      >
        {state === "pending"
          ? t`Downloading…`
          : state === "saved"
            ? compact
              ? t`Downloaded`
              : t(SAVED)
            : failureShown
              ? compact
                ? t`Download failed`
                : t(FAILED)
              : ""}
      </span>
    </>
  );
}

/** Results of the native media menu's Download, which has no control to show them. */
export function MediaMenuDownloadNotice() {
  const { t } = useLingui();
  const notify = useToastNotification();
  // The host sends the saved file's name, or null if the download failed.
  const show = useEffectEvent((name: string | null) => {
    if (name === null) notify(t(FAILED), "error");
    else notify(t(SAVED), "success");
  });
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unlisten = () => {};
    listen<string | null>("media-menu-download", ({ payload }) =>
      show(payload),
    ).then(
      (stop) => {
        if (active) unlisten = stop;
        else stop();
      },
      () => {},
    );
    return () => {
      active = false;
      unlisten();
    };
  }, []);
  return null;
}

// Messages whose batch is saving. The menu item remounts with each menu.
const batches = new Set<string>();

/** The message menu's item that saves each of a message's images to
 * Downloads in turn, as each image's own Download does. */
export function DownloadImagesMenuItem({
  messageId,
  attachments,
  drawn,
  media,
}: {
  messageId: string;
  attachments: readonly Attachment[];
  /** A plugin draws it as a card, not as an image. */
  drawn(attachment: Attachment): boolean;
  media(url: string): string | undefined;
}) {
  const notify = useToastNotification();
  const dismiss = useToastDismiss();
  const images = attachments
    .filter((attachment) => attachment.kind === "image" && !drawn(attachment))
    .map(({ url, name = "" }) => ({ source: media(url) ?? "", name }))
    .filter(({ source }) => isNativeMediaSource(source));
  if (images.length < 2) return null;
  const download = async () => {
    if (batches.has(messageId)) return;
    batches.add(messageId);
    const notice = notify(
      `Downloading ${images.length} images…`,
      "info",
      undefined,
      Infinity,
    );
    let failed = 0;
    for (const { source, name } of images)
      await downloadNativeMedia(source, name).catch(() => failed++);
    batches.delete(messageId);
    dismiss(notice);
    if (failed)
      notify(`Couldn’t download ${failed} of ${images.length} images`, "error");
    else notify(`Saved ${images.length} images to Downloads`, "success");
  };
  return (
    <MenuItem onClick={() => void download()}>
      <MenuIcon>
        <DownloadIcon />
      </MenuIcon>
      Download all images
    </MenuItem>
  );
}
