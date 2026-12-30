import {
  historySelection,
  historySelectionKey,
  type HistorySelection,
} from "../agents/history-presentation";
import { explicitProfileIds, profileKey } from "../relay/profile-links";
import { npubEncode } from "nostr-tools/nip19";
import type { PanelOpening, Panels } from "../panels/service";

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
/** One conversation's transcript of an agent this app runs, as an app-local
 * destination: never a public identity or an authority claim. */
export type TranscriptAddress = Readonly<{
  agent: string;
  /** Absent for the one session a community-scoped agent keeps. */
  channelId?: string | undefined;
  rootId?: string | undefined;
  /** Only the thread's own session, never its channel's in its place. */
  exact?: boolean | undefined;
  /** A session no conversation leads to, such as a timer's, by its row. */
  key?: string | undefined;
}>;
export function transcriptTarget({
  agent,
  channelId,
  rootId,
  exact,
  key,
}: TranscriptAddress): string {
  const query = new URLSearchParams({
    agent: agent.toLowerCase(),
    ...(channelId && { channel: channelId }),
    ...(channelId && rootId && { root: rootId }),
    ...(channelId && rootId && exact && { exact: "1" }),
    ...(key && { key }),
  });
  return `buzz:transcript?${query}`;
}
const hexId = /^[a-f0-9]{64}$/;
export function transcriptAddress(
  target: string,
): TranscriptAddress | undefined {
  if (!target.startsWith("buzz:transcript?")) return undefined;
  const query = new URLSearchParams(target.slice("buzz:transcript?".length));
  const address = {
    agent: query.get("agent") ?? "",
    channelId: query.get("channel") ?? undefined,
    rootId: query.get("root") ?? undefined,
    exact: query.has("exact"),
    key: query.get("key") ?? undefined,
  };
  return hexId.test(address.agent) &&
    (!address.rootId || hexId.test(address.rootId)) &&
    transcriptTarget(address) === target
    ? address
    : undefined;
}
/** The transcript `target` names, however exactly it was asked for, so both
 * ways of asking share a tab. Other targets are their own. */
export function transcriptBase(target: string): string {
  const address = transcriptAddress(target);
  return address ? transcriptTarget({ ...address, exact: false }) : target;
}
/** `opening` as the tab a host with tabs shows for it. A profile opened for a
 * transcript is that transcript's own tab, which takes over what the opening
 * asked for, so no profile is left behind it. */
export function transcriptOpening<T extends PanelOpening | undefined>(
  panels: Pick<Panels, "resolve">,
  opening: T,
): T | PanelOpening {
  const { askedTranscript } = (opening?.panel.component ??
    {}) as TranscriptOpener;
  const target = opening && askedTranscript?.(opening);
  const panel = target && panels.resolve(target);
  if (!panel) return opening;
  const from = profileHistoryBase(opening.target);
  const request = transcriptRequests.get(from);
  transcriptRequests.delete(from);
  if (request) transcriptRequests.set(target, request);
  return { ...opening, panel, target };
}
/** A profile panel's component names the transcript an opening asks for,
 * when that can have its own tab. */
export type TranscriptOpener = {
  askedTranscript?(opening: PanelOpening): string | undefined;
};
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
