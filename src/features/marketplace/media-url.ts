import { safeMessageUrl } from "../relay/message-content";

// Vite emits relative paths for bundled images and videos. Never interpret
// network paths or absolute URLs as local assets.
export function bundledMediaUrl(value?: string) {
  return value && /^\/?[\w.-][\w./-]*$/.test(value) ? value : undefined;
}

export function listingImageUrl(value?: string) {
  if (!value) return;
  if (bundledMediaUrl(value)) return value;
  const url = safeMessageUrl(value);
  if (!url) return;
  const host = new URL(url).hostname.replace(/\.$/, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("127.") ||
    host === "[::1]"
  )
    return;
  return url;
}
