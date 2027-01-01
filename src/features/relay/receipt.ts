import { readBoundedText } from "./read-bounded-text.ts";

/** Bound command receipt bytes before parsing or retaining secret-bearing text. */
export function readReceiptText(response: Response): Promise<string> {
  return readBoundedText(response, 16 * 1024, {
    missing: "Relay delivery receipt body missing",
    tooLarge: "Relay delivery receipt exceeds the size limit",
  });
}

/** A successful HTTP response confirms only the event named in its receipt. */
export async function readPublishReceipt(response: Response, id: string) {
  const text = await readReceiptText(response);
  const result = JSON.parse(text) as {
    accepted?: unknown;
    event_id?: unknown;
    message?: unknown;
  } | null;
  if (result?.event_id !== id || typeof result.accepted !== "boolean")
    throw new Error("Relay returned an invalid delivery receipt");
  return {
    accepted: result.accepted,
    message: typeof result.message === "string" ? result.message : undefined,
  };
}
