import { invoke, isTauri } from "@tauri-apps/api/core";
import { imageType } from "../relay/attachment-limits";

/** WebKit advertises some macOS images as Files with no accessible file, and
 * WebKitGTK advertises nothing for an image on Linux. Keep ordinary file,
 * rich-text and text paste on their existing paths. */
export function readUnexposedClipboardImage(
  event: Pick<ClipboardEvent, "isTrusted" | "clipboardData">,
): Promise<File | undefined> | undefined {
  const data = event.clipboardData;
  if (
    !event.isTrusted ||
    !data ||
    data.items.length ||
    data.files.length ||
    !isTauri() ||
    !hidesImage(data)
  )
    return;

  return invoke<ArrayBuffer>("clipboard_read_pasted_image").then((image) => {
    const type = imageType(new Uint8Array(image));
    if (type === "image/png")
      return new File([image], "Pasted image.png", { type });
    if (type === "image/jpeg")
      return new File([image], "Pasted image.jpg", { type });
  });
}

function hidesImage(data: DataTransfer) {
  if (/Mac/.test(navigator.platform))
    return data.types.length === 1 && data.types[0] === "Files";
  // WebKitGTK lists no type for text offered only as X11's UTF8_STRING either,
  // but still returns it.
  return (
    /Linux/.test(navigator.platform) &&
    !data.types.length &&
    !data.getData("text/plain")
  );
}
