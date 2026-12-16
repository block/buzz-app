// @vitest-environment jsdom
import { File } from "node:buffer";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import type { RelaySession } from "../relay/session";
import type { UploadedAttachment } from "../relay/attachments";
import type { ComposerCaptureProps } from "../conversation/contracts";
import {
  attachmentDraft,
  hasUnsavedAttachment,
  type AttachmentDraft,
} from "./attachment-draft";
import { useVoiceCapture, voiceCaptureActive } from "./useVoiceCapture";

// The automatic app restart waits on these module-wide reads, so this file
// keeps them apart from other draft tests' leftover stores.

const note = () =>
  Object.defineProperty(new File(["notes"], "note.txt"), "size", {
    value: 5,
  }) as unknown as globalThis.File;
const descriptor: UploadedAttachment = {
  name: "note.txt",
  url: `https://relay.test/media/${"a".repeat(64)}.txt`,
  type: "text/plain",
  size: 5,
  sha256: "a".repeat(64),
};

function relay() {
  const uploads: {
    resolve: (value: UploadedAttachment) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const upload = vi.fn(
    () =>
      new Promise<UploadedAttachment>((resolve, reject) =>
        uploads.push({ resolve, reject }),
      ),
  );
  return {
    session: { attachments: { upload } } as unknown as RelaySession,
    uploads,
  };
}

afterEach(() => localStorage.clear());

it("counts a file the restart would lose until it is uploaded to a saved draft", async () => {
  const { session, uploads } = relay();
  const draft = attachmentDraft(session, "saved", "one", false, [
    "restart",
    "draft:one:files",
  ]);
  const unsubscribe = draft.subscribe(() => {});
  act(() => void draft.add([note()]));
  expect(hasUnsavedAttachment()).toBe(true);

  // A failed upload leaves the only copy in memory, waiting for Retry.
  await waitFor(() => expect(uploads).toHaveLength(1));
  await act(async () => uploads[0]?.reject(new Error("relay down")));
  expect(draft.snapshot()[0]?.status).toBe("error");
  expect(hasUnsavedAttachment()).toBe(true);

  act(() => draft.retry(draft.snapshot()[0]?.id ?? ""));
  await waitFor(() => expect(uploads).toHaveLength(2));
  await act(async () => uploads[1]?.resolve(descriptor));
  expect(draft.snapshot()[0]?.status).toBe("ready");
  expect(hasUnsavedAttachment()).toBe(false);
  unsubscribe();
  act(() => draft.clear());
});

it("keeps counting an uploaded file whose save to storage failed", async () => {
  const { session, uploads } = relay();
  const draft = attachmentDraft(session, "full", "one", false, [
    "restart",
    "draft:full:files",
  ]);
  const unsubscribe = draft.subscribe(() => {});
  act(() => void draft.add([note()]));
  await waitFor(() => expect(uploads).toHaveLength(1));
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  await act(async () => uploads[0]?.resolve(descriptor));
  full.mockRestore();
  expect(draft.snapshot()[0]?.status).toBe("ready");
  expect(hasUnsavedAttachment()).toBe(true);

  act(() => draft.clear());
  expect(hasUnsavedAttachment()).toBe(false);
  unsubscribe();
});

it("counts even an uploaded file in a draft that is not saved, until it is cleared", async () => {
  const { session, uploads } = relay();
  const draft = attachmentDraft(session, "unsaved", "one");
  const unsubscribe = draft.subscribe(() => {});
  act(() => void draft.add([note()]));
  await waitFor(() => expect(uploads).toHaveLength(1));
  await act(async () => uploads[0]?.resolve(descriptor));
  expect(draft.snapshot()[0]?.status).toBe("ready");
  expect(hasUnsavedAttachment()).toBe(true);

  act(() => draft.clear());
  expect(hasUnsavedAttachment()).toBe(false);
  unsubscribe();
});

it("counts a voice capture from its start until it is canceled or its composer closes", () => {
  const store = { snapshot: () => [] } as unknown as AttachmentDraft;
  const Capture = (() => null) as ComponentType<ComposerCaptureProps>;
  const first = renderHook(() => useVoiceCapture(store, false, () => {}));
  expect(voiceCaptureActive()).toBe(false);

  let stop: (() => void) | false = false;
  act(() => {
    stop = first.result.current.begin(Capture);
  });
  expect(voiceCaptureActive()).toBe(true);
  act(() => {
    if (stop) stop();
  });
  expect(voiceCaptureActive()).toBe(false);

  act(() => void first.result.current.begin(Capture));
  expect(voiceCaptureActive()).toBe(true);
  first.unmount();
  expect(voiceCaptureActive()).toBe(false);
});
