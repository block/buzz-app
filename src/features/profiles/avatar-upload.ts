import { prepareAttachment } from "../messages/prepare-attachment";
import {
  cleanWebp,
  headerDimensions,
  pngChunks,
  readGif,
  webpChunks,
} from "../messages/image-metadata";
import { mediaUrl } from "../relay/transport";
import { UploadError, type UploadProgress } from "../relay/attachments";
import { nativeIdentityEnabled } from "../identity/service";
import { nativeMediaUrl } from "../relay/native";
import { connectCommunityTransport } from "../communities/connection";
import {
  communityDestination,
  RelayPolicyError,
} from "../communities/destination";
import {
  animatedAvatarPicture,
  avatarSource,
  legacyEmojiPicture,
} from "../../shared/avatar-source";
import {
  IMAGE_MAX_PIXELS,
  imageType,
  mediaByteLimit,
} from "../relay/attachment-limits";
import { playsAsAvatarAnimation } from "./avatar-animation";

/** Shared save policy; display-only inherited artwork may still fail validation. */
export function avatarPictureError(value: string): string | undefined {
  if (
    !value ||
    (value.length <= 2048 && avatarSource(value)?.startsWith("https://"))
  )
    return undefined;
  return "Use an HTTPS image URL without credentials (up to 2,048 characters), or remove the avatar.";
}

/** A personal profile also saves old Buzz's emoji SVG as-is: Buzz mobile still
 * writes and reads it. Agents save HTTPS pictures only. */
export const profilePictureError = (value: string) =>
  legacyEmojiPicture(value.trim()) ? undefined : avatarPictureError(value);

export function avatarPreview(
  value: string,
  community?: string,
  size?: "small",
): string | undefined {
  const source = avatarSource(value);
  if (!source || !community || source.startsWith("data:")) return source;
  try {
    return communityMedia(community)(source, size);
  } catch (error) {
    if (error instanceof RelayPolicyError) return undefined;
    throw error;
  }
}

/** Relay-hosted media of one community through the host's media adapter. */
export function communityMedia(community: string) {
  const { id, url } = communityDestination(community);
  const proxy = nativeIdentityEnabled()
    ? nativeMediaUrl
    : (target: string) =>
        `/api/relay/${encodeURIComponent(id)}/media?url=${encodeURIComponent(target)}`;
  return (source: string, size?: "small") => mediaUrl(source, proxy, url, size);
}

/** Refuses an image too large, or too empty, to upload as an avatar. */
export function checkAvatarUploadSize(file: Blob) {
  if (!file.size || file.size > 50 * 1024 * 1024)
    throw new Error("Choose an image smaller than 50 MiB.");
}

/** Use the existing host upload/preparation contract, never an agent key in React. */
export async function uploadAvatar(
  file: File,
  community: string,
  signal: AbortSignal,
  progress?: UploadProgress,
): Promise<string> {
  if (!/^image\/(png|jpeg|gif|webp|heic|heif)$/.test(file.type))
    throw new Error("Choose a PNG, JPEG, GIF, WebP or HEIC image.");
  checkAvatarUploadSize(file);
  const transport = await connectCommunityTransport(
    communityDestination(community).id,
    signal,
  );
  if (!transport.uploadAttachment)
    throw new Error("Image uploads are unavailable on this connection.");
  const prepared = await prepareAttachment(file, signal, true);
  const result = await transport.uploadAttachment(
    prepared,
    signal,
    progress,
    "avatar",
  );
  signal.throwIfAborted();
  if (!result.type.startsWith("image/") || !avatarSource(result.url))
    throw new Error("The server did not return an avatar image.");
  return result.url;
}

type AnimatedAvatarFiles = { poster: File; animation: File };

/** Prepare an animation and the still used in small avatars and reduced motion. */
export async function readAnimatedAvatarImage(
  file: File,
  signal: AbortSignal,
): Promise<AnimatedAvatarFiles | "still-only" | undefined> {
  // The bytes decide, not the name: a GIF named .png still has its frames.
  const type = imageType(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
  if (type !== "image/gif" && type !== "image/webp") return;
  if (!file.size || file.size > mediaByteLimit(type))
    throw new UploadError("size");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const gif = type === "image/gif" ? readGif(bytes) : undefined;
  if (
    gif
      ? gif.frames < 2
      : !webpChunks(bytes).some(({ kind }) => kind === "ANMF")
  )
    return;
  const clean = gif ? gif.toBlob() : cleanWebp(bytes, true);
  // What's uploaded must pass the check it meets again before it plays.
  if (!playsAsAvatarAnimation(new Uint8Array(await clean.arrayBuffer())))
    return "still-only";
  signal.throwIfAborted();
  const poster = await prepareAvatarStill(clean, signal);
  // Named by its bytes: a GIF called .heic must not reach HEIC conversion.
  const name = `${file.name.replace(/\.[^./]*$/, "") || "avatar"}.${type.slice(6)}`;
  return { poster, animation: new File([clean], name, { type }) };
}

/** The largest still an avatar picker takes; a prepared still always fits. */
export const AVATAR_STILL_MAX_BYTES = 380 * 1024;
// Even incompressible RGBA fits at the last edge: 128 * 128 * 4 bytes.
const stillEdges = [512, 384, 256, 128];

/** Save an animated image's still as a regular avatar: a GIF or WebP's first
 * frame, or a PNG's default image, which can differ from its first frame. */
export async function prepareAvatarStill(
  source: Blob,
  signal: AbortSignal,
): Promise<File> {
  // Size it from its header and frames first: decoding allocates every pixel.
  const bytes = new Uint8Array(await source.arrayBuffer());
  const type = imageType(bytes.subarray(0, 32));
  const size =
    type === "image/gif"
      ? readGif(bytes)
      : type === "image/webp"
        ? headerDimensions(type, webpChunks(bytes))
        : type === "image/png"
          ? headerDimensions(type, pngChunks(bytes))
          : undefined;
  if (
    !size?.width ||
    !size.height ||
    size.width * size.height > IMAGE_MAX_PIXELS
  )
    throw new UploadError("dimensions");
  signal.throwIfAborted();
  const image = await createImageBitmap(source);
  const canvas = document.createElement("canvas");
  try {
    // A noisy frame can make a large PNG: step down until it fits.
    for (const edge of stillEdges) {
      signal.throwIfAborted();
      const scale = Math.min(1, edge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare the avatar preview.");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const poster = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (value) =>
            value
              ? resolve(value)
              : reject(new Error("Could not prepare the avatar preview.")),
          "image/png",
        ),
      );
      signal.throwIfAborted();
      if (poster.size <= AVATAR_STILL_MAX_BYTES)
        return new File([poster], "avatar.png", { type: "image/png" });
    }
    throw new UploadError("size");
  } finally {
    image.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Upload both parts using the existing owner-signed picker upload. */
export async function uploadAnimatedAvatar(
  parts: AnimatedAvatarFiles,
  community: string,
  signal: AbortSignal,
  progress?: UploadProgress,
): Promise<string> {
  const transport = await connectCommunityTransport(
    communityDestination(community).id,
    signal,
  );
  if (!transport.uploadAttachment)
    throw new Error("Image uploads are unavailable on this connection.");
  const poster = await prepareAttachment(parts.poster, signal, true);
  // Each upload reports its own bytes, so give each part a fixed share.
  const share =
    (start: number, size: number): UploadProgress =>
    (sent, total) =>
      progress?.(start + size * Math.min(1, total ? sent / total : 0), 1);
  const moving = await transport.uploadAttachment(
    parts.animation,
    signal,
    progress && share(0, 0.9),
  );
  signal.throwIfAborted();
  const still = await transport.uploadAttachment(
    poster,
    signal,
    progress && share(0.9, 0.1),
  );
  signal.throwIfAborted();
  if (moving.type !== parts.animation.type || !still.type.startsWith("image/"))
    throw new Error("The server did not return an animated avatar.");
  return animatedAvatarPicture(still.url, moving.url);
}

/** The emoji's longer side as a share of the image: by default the square
 * inscribed in a circular avatar, so clipping never crops it. */
export const emojiAvatarScale = 0.7;

/** Fit painted pixels: emoji font metrics differ between browser engines.
 * `offset` and `x` move the emoji down and right, in image widths. */
export function paintEmojiAvatar(
  canvas: HTMLCanvasElement,
  emoji: string,
  color?: string,
  scale = emojiAvatarScale,
  offset = 0,
  x = 0,
) {
  canvas.width = canvas.height = 512;
  const context = canvas.getContext("2d");
  const probe = document.createElement("canvas").getContext("2d", {
    willReadFrequently: true,
  });
  if (!context || !probe)
    throw new Error("Emoji images are unavailable in this browser.");
  // Measure the artwork once, then paint it at the font size that fits, so
  // even a zoomed emoji is drawn at full resolution.
  const paint = (
    target: CanvasRenderingContext2D,
    size: number,
    x: number,
    y: number,
  ) => {
    target.font = `${size}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    target.textAlign = "center";
    target.textBaseline = "middle";
    target.fillStyle = "#000000";
    target.fillText(emoji, x, y);
  };
  probe.canvas.width = probe.canvas.height = 1024;
  paint(probe, 516, 512, 512);
  const pixels = probe.getImageData(0, 0, 1024, 1024);
  let left = 1024;
  let right = -1;
  let top = 1024;
  let bottom = -1;
  for (let y = 0; y < 1024; y++) {
    for (let x = 0; x < 1024; x++) {
      // Ignore the nearly transparent fringe/shadow around Apple emoji artwork.
      if ((pixels.data[(y * 1024 + x) * 4 + 3] ?? 0) < 32) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (color) {
    context.fillStyle = color;
    context.fillRect(0, 0, 512, 512);
  }
  if (right < left) return;
  const fit = (512 * scale) / Math.max(right - left + 1, bottom - top + 1);
  paint(
    context,
    516 * fit,
    256 + 512 * x - ((left + right + 1) / 2 - 512) * fit,
    256 + 512 * offset - ((top + bottom + 1) / 2 - 512) * fit,
  );
}

/** Persist ordinary square artwork; Avatar owns human/agent clipping. A
 * `transparent` color leaves the background clear. */
export async function emojiAvatar(
  emoji: string,
  color: string,
  scale = emojiAvatarScale,
  offset = 0,
  x = 0,
): Promise<File> {
  if (
    !emoji ||
    emoji.length > 64 ||
    (color !== "transparent" && !/^#[0-9a-f]{6}$/i.test(color))
  )
    throw new Error("Choose an emoji and a background color.");
  const canvas = document.createElement("canvas");
  paintEmojiAvatar(canvas, emoji, color, scale, offset, x);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) =>
        value
          ? resolve(value)
          : reject(new Error("Could not prepare the emoji image.")),
      "image/png",
    ),
  );
  return new File([blob], "avatar.png", { type: "image/png" });
}

/** Pan and zoom over a square frame. `x` and `y` move the image center, in
 * frame widths; `zoom` 1 covers the frame, as an uncropped avatar does. */
export type AvatarCrop = { zoom: number; x: number; y: number };

export const uncropped: AvatarCrop = { zoom: 1, x: 0, y: 0 };

/** The image's box in frame widths, keeping the frame covered. `aspect` is
 * the image's width over its height. */
export function avatarCropBox(aspect: number, { zoom, x, y }: AvatarCrop) {
  const width = zoom * Math.max(1, aspect);
  const height = zoom * Math.max(1, 1 / aspect);
  const clamp = (value: number, size: number) =>
    Math.min((size - 1) / 2, Math.max((1 - size) / 2, value));
  const crop = { zoom, x: clamp(x, width), y: clamp(y, height) };
  return {
    crop,
    width,
    height,
    left: (1 - width) / 2 + crop.x,
    top: (1 - height) / 2 + crop.y,
  };
}

/** Paint the framed part of an image as square PNG artwork. */
export async function croppedAvatar(
  image: HTMLImageElement,
  crop: AvatarCrop,
): Promise<File> {
  const { width, height, left, top } = avatarCropBox(
    image.naturalWidth / image.naturalHeight,
    crop,
  );
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const context = canvas.getContext("2d");
  if (!context)
    throw new Error("Image cropping is unavailable in this browser.");
  context.imageSmoothingQuality = "high";
  context.drawImage(image, left * 512, top * 512, width * 512, height * 512);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) =>
        value ? resolve(value) : reject(new Error("Could not crop the image.")),
      "image/png",
    ),
  );
  return new File([blob], "avatar.png", { type: "image/png" });
}
