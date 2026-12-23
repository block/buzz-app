import type { JsonValue } from "../../features/navigation/targets";

/** A global-instructions draft a plugin asked the user to review. The text
 * stays here, in memory: navigation carries only the opaque `token`. */
export type Proposal = Readonly<{
  token: string;
  draft: string;
  /** The proposing plugin's name, as shown to the user. */
  by: string;
  /** The account the proposal was made for; another account never sees it. */
  subject: string;
  /** The unsaved text the user had in the editor when the proposal came. */
  displaced?: string;
}>;

const MAX_PENDING = 8;

/** Proposals wait here until the user saves or discards them. */
export function createProposals() {
  const pending = new Map<string, Proposal>();
  const unsaved = new Map<string, string>();
  return {
    add(proposal: Omit<Proposal, "token" | "displaced">): string {
      const token = crypto.randomUUID();
      const displaced = unsaved.get(proposal.subject);
      pending.set(
        token,
        Object.freeze({
          ...proposal,
          token,
          ...(displaced === undefined ? {} : { displaced }),
        }),
      );
      for (const old of [...pending.keys()].slice(
        0,
        Math.max(0, pending.size - MAX_PENDING),
      ))
        pending.delete(old);
      return token;
    },
    /** The proposal for `token`, or undefined once resolved or unknown. */
    get: (token: string) => pending.get(token),
    resolve(token: string) {
      pending.delete(token);
    },
    /** The editor's unsaved text for an account, so a proposal arriving while
     * it is open does not silently replace it. */
    setUnsaved(subject: string, text: string | undefined) {
      if (text === undefined) unsaved.delete(subject);
      else unsaved.set(subject, text);
    },
  };
}
export type Proposals = ReturnType<typeof createProposals>;

/** What a Settings route asks of Remote agents → Instructions. */
export function instructionsRoute(
  route: Readonly<{ version: number; params: JsonValue }> | undefined,
): Readonly<{ proposal?: string }> | undefined {
  if (route?.version !== 1) return undefined;
  const params = route.params;
  if (params === "instructions") return {};
  if (!params || typeof params !== "object" || Array.isArray(params))
    return undefined;
  const fields = params as { readonly [key: string]: JsonValue };
  if (fields.view !== "instructions") return undefined;
  return typeof fields.proposal === "string"
    ? { proposal: fields.proposal }
    : {};
}
