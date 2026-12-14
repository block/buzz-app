import { expect, it } from "vitest";
import {
  type ClaudeTurnErrorContext,
  type ClaudeTurnRecovery,
  classifyClaudeTurnError,
  explainClaudeTurnError,
  formatClaudeTurnError,
} from "./turn-errors";

/** As a turn fails once a sign-in ran out, though setup still finds it. */
const EXPIRED =
  "Failed to authenticate: OAuth session expired and could not be refreshed";
const settings = "buzz://settings?section=agents";
/** Buzz's own refusal, as an authentication method words it. */
const REFUSED = "Claude can't start without credentials.";
const context = (recovery: ClaudeTurnRecovery): ClaudeTurnErrorContext => ({
  settings,
  recovery,
  refusedByBuzz: (raw) => raw.includes(REFUSED),
});
const INTERACTIVE = context({ mode: "interactive" });

it.each([
  [EXPIRED, "oauth-session-expired"],
  // An expired session is also a failure to authenticate: expiry wins.
  [
    `API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth session expired and could not be refreshed"}}`,
    "oauth-session-expired",
  ],
  ["Invalid API key · Fix external API key", "auth-rejected"],
  [
    `API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`,
    "auth-rejected",
  ],
  // Claude suggests `/login` for a refused key too: the refusal wins.
  ["Invalid API key · Please run /login", "auth-rejected"],
  ["Not logged in · Please run /login", "sign-in-required"],
  ["OAuth token has expired. Please run /login", "sign-in-required"],
  ["OAuth token has expired", "sign-in-required"],
  ["Error: overloaded", "unknown"],
  ["OAuth session expired", "unknown"],
  ["MCP server example: OAuth token expired, reconnecting", "unknown"],
  ["The request expired and could not be retried", "unknown"],
  ["fetch failed: https://example.org/login returned 503", "unknown"],
] as const)("reads %j as %s", (raw, kind) => {
  expect(classifyClaudeTurnError(raw)).toBe(kind);
});

it("sends an interactive sign-in to Settings to sign in again, never to a key", () => {
  const expired = explainClaudeTurnError(EXPIRED, INTERACTIVE);
  expect(expired).toBe(
    `Claude Code's sign-in on this computer expired. Head to [Settings](${settings}) to sign in again.`,
  );
  const explanations = [
    expired,
    explainClaudeTurnError("Invalid API key · Please run /login", INTERACTIVE),
    explainClaudeTurnError("Not logged in · Please run /login", INTERACTIVE),
    explainClaudeTurnError(REFUSED, INTERACTIVE),
  ];
  for (const explanation of explanations) {
    expect(explanation).toContain(`[Settings](${settings}) to sign in`);
    expect(explanation).not.toMatch(/key|token|CLI/i);
  }
  expect(explainClaudeTurnError("Error: overloaded", INTERACTIVE)).toBe(
    undefined,
  );
});

it.each([
  { mode: "interactive" },
  { mode: "own-setup", savedKey: false },
  { mode: "own-setup", savedKey: true },
  { mode: "api-key" },
] as const)(
  "quotes Claude once, Buzz's own refusal never, and leaves other errors alone ($mode, $savedKey)",
  (recovery) => {
    const told = context(recovery);
    const report = formatClaudeTurnError(EXPIRED, told);
    expect(report).toBe(
      `${explainClaudeTurnError(EXPIRED, told)}\n\nClaude said:\n> ${EXPIRED}`,
    );
    expect(report.split(EXPIRED)).toHaveLength(2);
    expect(formatClaudeTurnError(REFUSED, told)).toBe(
      explainClaudeTurnError(REFUSED, told),
    );
    const other = "  Error: overloaded\n";
    expect(formatClaudeTurnError(other, told)).toBe(other);
  },
);
