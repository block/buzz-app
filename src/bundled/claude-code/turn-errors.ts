// What a failed Claude turn's report says when the failure is about
// credentials: which of Claude's errors those are, and how the person
// recovers, in Markdown. Builds can replace `auth.tsx`, so none of this lives
// there: every way of authenticating gets the same recognition, and says only
// how its credentials are recovered (`ClaudeTurnRecovery`). Security reviews'
// failures are not turns' and stay with `ClaudeAuth.explain`.
import { withProviderWords } from "../../features/agents/failure-words";

/** What Claude's error says went wrong with its credentials, if anything. */
export type ClaudeTurnErrorKind =
  | "oauth-session-expired"
  | "auth-rejected"
  | "sign-in-required"
  | "unknown";

/** How this build's Claude credentials are recovered, as last known:
 * `interactive` signs in again in setup; `own-setup` is the person's own
 * Claude setup, fixed with the Claude CLI, beside a saved API key or not;
 * `api-key` is a key added or replaced in setup. */
export type ClaudeTurnRecovery =
  | Readonly<{ mode: "interactive" }>
  | Readonly<{ mode: "own-setup"; savedKey: boolean }>
  | Readonly<{ mode: "api-key" }>;

export type ClaudeTurnErrorContext = Readonly<{
  /** Where credentials are managed: a `buzz://settings` link. */
  settings: string;
  recovery: ClaudeTurnRecovery;
  /** Whether the error is Buzz's own refusal to start Claude, which the
   * authentication method words, rather than anything Claude said. */
  refusedByBuzz: (raw: string) => boolean;
}>;

/** A sign-in that ran out and that Claude could not renew by itself. */
const SESSION_EXPIRED = /OAuth session expired\b[^\n]*could not be refreshed/i;
/** Anthropic refused the credentials; turns end with "Invalid API key · Fix
 * external API key". */
const REJECTED = /authentication_error|invalid x-api-key|invalid api key/i;
/** Claude has nothing to authenticate with. `/login` counts only as an
 * instruction ("Please run /login"), never as part of a path or URL. */
const SIGNED_OUT = /not logged in|(?:^|\s)\/login\b|OAuth token has expired/i;

/** Which credential failure Claude's error reports. The most specific wins:
 * an expired session is also reported as a failure to authenticate. Anything
 * else is unknown, however much it mentions OAuth or expiry. */
export function classifyClaudeTurnError(raw: string): ClaudeTurnErrorKind {
  if (SESSION_EXPIRED.test(raw)) return "oauth-session-expired";
  if (REJECTED.test(raw)) return "auth-rejected";
  if (SIGNED_OUT.test(raw)) return "sign-in-required";
  return "unknown";
}

/** The explanation, and whether the error it explains is Claude's words. */
function explained(
  raw: string,
  { settings, recovery, refusedByBuzz }: ClaudeTurnErrorContext,
): Readonly<{ text: string; said: boolean }> | undefined {
  const link = `[Settings](${settings})`;
  if (refusedByBuzz(raw))
    return {
      text:
        recovery.mode === "interactive"
          ? `Claude Code is signed out. Head to ${link} to sign in.`
          : `Claude is missing an API key. Head to ${link} to add one.`,
      said: false,
    };
  const kind = classifyClaudeTurnError(raw);
  if (kind === "unknown") return undefined;
  const expired = kind === "oauth-session-expired";
  let text: string;
  if (recovery.mode === "interactive")
    text = expired
      ? `Claude Code's sign-in on this computer expired. Head to ${link} to sign in again.`
      : kind === "auth-rejected"
        ? `Claude Code could not authenticate. Head to ${link} to sign in again.`
        : `Claude Code is signed out. Head to ${link} to sign in.`;
  // An expired session is never the key's, so no key is offered for it; the
  // link is to review the setup, not a promise of signing in there.
  else if (expired)
    text = `Claude's connection on this computer expired. Use the Claude CLI to make sure your connection is working, then try again. Open ${link} to review your Claude setup.`;
  // Claude's words don't say which credential failed. Beside the person's
  // own setup, a saved key is still what protected launches use.
  else if (recovery.mode === "own-setup")
    text = recovery.savedKey
      ? `Claude could not authenticate. Protected agents use the API key in ${link}: replace it there if it was revoked or ran out of credit. Other agents use your own Claude setup: fix it with the Claude CLI. Then try again.`
      : "Claude could not authenticate with your own Claude setup. Fix it with the Claude CLI, then try again.";
  else
    text =
      kind === "auth-rejected"
        ? `Anthropic rejected Claude's API key. It may have been revoked or run out of credit. Head to ${link} to replace it.`
        : `Claude could not authenticate. Open ${link} to check its API key, or use the Claude CLI to set up your own connection. Then try again.`;
  return { text, said: true };
}

/** A failed turn's error as the person can act on it, in Markdown, without
 * Claude's words; undefined for an error that isn't about credentials. Only
 * reads what it is given: it checks, signs in and restarts nothing. */
export function explainClaudeTurnError(
  raw: string,
  context: ClaudeTurnErrorContext,
) {
  return explained(raw, context)?.text;
}

/** A failed turn's error as its report in the conversation says it: the
 * explanation, then Claude's words quoted once; Buzz's own refusal unquoted,
 * since Claude said nothing; and any other error exactly as it came. */
export function formatClaudeTurnError(
  raw: string,
  context: ClaudeTurnErrorContext,
) {
  const found = explained(raw, context);
  if (!found) return raw;
  return found.said ? withProviderWords(found.text, "Claude", raw) : found.text;
}
