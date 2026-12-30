import {
  historySelection,
  historySelectionKey,
  type HistorySelection,
} from "../agents/history-presentation";
import { explicitProfileIds, profileKey } from "../relay/profile-links";
import { npubEncode } from "nostr-tools/nip19";

export { explicitProfileIds, profileKey };

/** Public identity locator, not a relay hint or an authority claim. */
export function profileTarget(
  pubkey: string,
  hint?: { agent: boolean },
): string | undefined {
  return /^[a-f0-9]{64}$/i.test(pubkey)
    ? hint?.agent
      ? `buzz:agent-profile:${pubkey.toLowerCase()}`
      : `nostr:${npubEncode(pubkey.toLowerCase())}`
    : undefined;
}

/** App-local avatar presentation only; never evidence of ownership or control. */
export function profileAgentHint(target: string): boolean {
  return /^buzz:agent-profile:[a-f0-9]{64}$/.test(target);
}

export function profilePanelKey(target: string): string | undefined {
  if (profileHistoryActive(target)) {
    const base = profileHistoryBase(target);
    return profilePanelKey(base) ?? profileActivityViewKey(base);
  }
  return profileAgentHint(target)
    ? target.slice("buzz:agent-profile:".length)
    : profileKey(target);
}

/** App-local Activity destination, never a public identity or authority
 * claim. An agent has one, so its Activity tab is reused however it opens; an
 * opener that knows the conversation asks for its transcript with
 * `openProfileTranscript`. */
export function profileActivityViewTarget(pubkey: string): string | undefined {
  return profileTarget(pubkey)
    ? `buzz:profile?agent=${pubkey.toLowerCase()}&tab=activity`
    : undefined;
}
export function profileActivityViewKey(target: string): string | undefined {
  target = profileHistoryBase(target);
  try {
    const agent = new URL(target).searchParams.get("agent");
    return agent && target === profileActivityViewTarget(agent)
      ? agent
      : undefined;
  } catch {
    return undefined;
  }
}
/** Transcript destinations an opener has just opened, not yet claimed by the
 * profile shown for them. Each opening is numbered, so a profile can tell a
 * new one from one it already has. */
export type TranscriptInvocation = Readonly<{
  channelId: string;
  rootId: string;
}>;
const transcriptRequests = new Map<
  string,
  { opening: number; invocation: TranscriptInvocation | undefined }
>();
/** The Buzz events an opening asks its transcript to show, by opening. */
const transcriptFocus = new Map<number, readonly string[]>();
const transcriptListeners = new Set<() => void>();
let transcriptOpenings = 0;
const changed = () => {
  for (const listener of transcriptListeners) listener();
};
export function subscribeProfileTranscripts(listener: () => void) {
  transcriptListeners.add(listener);
  return () => void transcriptListeners.delete(listener);
}
/** Opens an Activity `target` through `open`, asking the profile it opens
 * to show its conversation's transcript once. A target that is only shown
 * again, as when its retained tab remounts on returning to the channel, asks
 * for nothing. `focus` names the Buzz events whose turn the transcript shows
 * first: a message, and the message it answers. */
export function openProfileTranscript(
  target: string,
  open: (target: string) => boolean,
  focus?: readonly string[],
  invocation?: TranscriptInvocation,
): boolean {
  if (!profileActivityViewKey(target)) return open(target);
  const base = profileHistoryBase(target);
  const opening = ++transcriptOpenings;
  transcriptRequests.set(base, { opening, invocation });
  if (focus?.length) transcriptFocus.set(opening, focus);
  const opened = open(target);
  if (!opened) {
    for (const [asked, request] of transcriptRequests)
      if (request.opening === opening) transcriptRequests.delete(asked);
    transcriptFocus.delete(opening);
  }
  changed();
  return opened;
}
/** The reader's presses and key presses so far, so a transcript opened for
 * them can tell whether they have since moved on themselves. */
let inputs = 0;
if (typeof window !== "undefined")
  for (const type of ["pointerdown", "keydown"])
    window.addEventListener(type, () => void inputs++, true);
export const readerInputs = () => inputs;
/** Takes the events `opening` asked its transcript to show. */
export function claimTranscriptFocus(
  opening: number,
): readonly string[] | undefined {
  const focus = transcriptFocus.get(opening);
  transcriptFocus.delete(opening);
  return focus;
}
/** The opening still asking `target`'s profile for its transcript. */
export function profileTranscriptRequest(target: string): number | undefined {
  return transcriptRequests.get(profileHistoryBase(target))?.opening;
}
/** The exact invocation behind a pending app-owned transcript request. */
export function profileTranscriptInvocation(target: string) {
  return transcriptRequests.get(profileHistoryBase(target))?.invocation;
}
/** Takes `target`'s opening for the profile now showing it, so a profile
 * mounted later, as on returning to the channel, finds nothing to act on. */
export function claimProfileTranscript(target: string): number | undefined {
  target = profileHistoryBase(target);
  const opening = transcriptRequests.get(target)?.opening;
  if (transcriptRequests.delete(target)) changed();
  return opening;
}
/** Hands the transcript `from`'s opening asked for to `to`, shown instead. */
export function moveProfileTranscript(from: string, to: string) {
  const base = profileHistoryBase(from);
  const request = transcriptRequests.get(base);
  if (!request) return;
  transcriptRequests.delete(base);
  transcriptRequests.set(to, request);
}
/** One conversation's transcript of an agent this app runs, as an app-local
 * destination: never a public identity or an authority claim. */
export type TranscriptAddress = Readonly<{
  agent: string;
  /** Absent for the one session a community-scoped agent keeps. */
  channelId?: string | undefined;
  rootId?: string | undefined;
  /** A session started outside any conversation, such as a timer's. */
  key?: string | undefined;
}>;
export function transcriptTarget(address: TranscriptAddress): string {
  const { agent, channelId, rootId, key } = address;
  const query = new URLSearchParams({
    agent,
    ...(channelId && { channel: channelId }),
    ...(rootId && { root: rootId }),
    ...(key && { key }),
  });
  return `buzz:transcript?${query}`;
}
export function transcriptAddress(
  target: string,
): TranscriptAddress | undefined {
  if (!target.startsWith("buzz:transcript?")) return undefined;
  const query = new URLSearchParams(target.slice("buzz:transcript?".length));
  const address = {
    agent: query.get("agent") ?? "",
    channelId: query.get("channel") ?? undefined,
    rootId: query.get("root") ?? undefined,
    key: query.get("key") ?? undefined,
  };
  return /^[a-f0-9]{64}$/.test(address.agent) &&
    transcriptTarget(address) === target
    ? address
    : undefined;
}
/** A config version inspector within the existing owned-agent profile. */
export function profileHistoryRoute(target: string) {
  const [base, fragment, extra] = target.split("#");
  return base && fragment?.startsWith("version=") && extra === undefined
    ? historySelection(fragment.slice("version=".length))
    : undefined;
}
export function profileHistoryTarget(
  target: string,
  selected?: HistorySelection,
) {
  const base = profileHistoryBase(target);
  return selected
    ? `${base}#version=${historySelectionKey(selected)}`
    : `${base}#versions`;
}

export function profileHistoryActive(target: string) {
  return (
    (target.split("#").length === 2 && target.endsWith("#versions")) ||
    !!profileHistoryRoute(target)
  );
}

/** A profile's version addresses share its opening; unknown fragments stay exact. */
export function profileHistoryBase(target: string): string {
  return profileHistoryActive(target)
    ? (target.split("#")[0] as string)
    : target;
}
