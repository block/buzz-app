import { invoke, isTauri } from "@tauri-apps/api/core";
import { UPLOAD_MAX_BYTES } from "../relay/attachment-limits";

type Dropped = Readonly<{ index: number; name: string; size: number }>;

/** Since 2.50.3 WebKitGTK shows a page a drag of files as a link list with no
 * content, and no "Files". A dragged link lists plain text as well. */
const hidesFiles = (event: DragEvent) => {
  const types = event.dataTransfer?.types;
  return (
    !!types?.includes("text/uri-list") &&
    !types.includes("text/plain") &&
    !types.includes("Files")
  );
};

/** What a drag of `files` looks like where the engine shows them. */
function transferOf(files: readonly File[]) {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  // A script's own transfer ignores what a handler sets here.
  Object.defineProperty(transfer, "dropEffect", {
    value: "copy",
    writable: true,
  });
  return transfer;
}

function send(
  type: string,
  target: EventTarget,
  from: DragEvent,
  files: readonly File[],
) {
  const event = new DragEvent(type, {
    bubbles: true,
    cancelable: type !== "dragleave",
    composed: true,
    clientX: from.clientX,
    clientY: from.clientY,
    screenX: from.screenX,
    screenY: from.screenY,
    ctrlKey: from.ctrlKey,
    shiftKey: from.shiftKey,
    altKey: from.altKey,
    metaKey: from.metaKey,
    relatedTarget: from.relatedTarget,
    dataTransfer: transferOf(files),
  });
  target.dispatchEvent(event);
  return event;
}

async function read({ index, name, size }: Dropped) {
  // Past what anything here takes: its size alone gets it refused by name.
  if (size > UPLOAD_MAX_BYTES)
    return Object.defineProperty(new File([], name), "size", { value: size });
  const bytes = await invoke<ArrayBuffer>("dropped_file", { index });
  return new File([bytes], name, { type: typeOf(name) });
}

/** The types a page acts on by itself; any other file goes by its name. */
const TYPES: Readonly<Record<string, string>> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  md: "text/markdown",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  wav: "audio/wav",
  webm: "video/webm",
  webp: "image/webp",
};
const typeOf = (name: string) =>
  TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "";

/** On Linux, turns a drag whose files the engine hides into the file drag it
 * is, so every drop area works as it does elsewhere. The native side knows the
 * files and gives them out once, after the drop. Returns how to stop. */
export function revealHiddenFileDrops(): () => void {
  if (!isTauri() || !navigator.platform.startsWith("Linux")) return () => {};
  // A picture dragged out of the app itself lists the same types.
  let own = false;
  const begin = () => {
    own = true;
  };
  const end = () => {
    own = false;
  };
  // Pages see that a drag has files before they can read any.
  const unread = [new File([], "file")];
  const handle = (event: DragEvent) => {
    const { target, type } = event;
    if (own || !target || !hidesFiles(event)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (type === "drop") {
      void drop(event, target);
      return;
    }
    const shown = send(type, target, event, unread);
    if (type !== "dragleave" && event.dataTransfer)
      event.dataTransfer.dropEffect = shown.defaultPrevented
        ? (shown.dataTransfer?.dropEffect ?? "none")
        : "none";
  };
  const drop = async (event: DragEvent, target: EventTarget) => {
    let files: File[] = [];
    try {
      files = await Promise.all(
        (await invoke<Dropped[]>("dropped_files")).map(read),
      );
    } catch (error) {
      console.error("Could not take the dropped files", error);
    }
    // With nothing to give, a leave takes the "drop here" marks away.
    if (files.length) send("drop", target, event, files);
    else send("dragleave", target, event, unread);
  };
  const kinds = ["dragenter", "dragover", "dragleave", "drop"] as const;
  for (const kind of kinds) window.addEventListener(kind, handle, true);
  window.addEventListener("dragstart", begin, true);
  window.addEventListener("dragend", end, true);
  return () => {
    window.removeEventListener("dragstart", begin, true);
    window.removeEventListener("dragend", end, true);
    for (const kind of kinds) window.removeEventListener(kind, handle, true);
  };
}
