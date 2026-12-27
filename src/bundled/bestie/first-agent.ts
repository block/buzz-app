import type { RegisteredAgentType } from "../../features/agents/types";

/** How long a provider's first-agent call may take before it is given up on. */
export const FIRST_AGENT_TIMEOUT_MS = 10_000;

export type FirstHostedType =
  | Readonly<{ status: "ready"; type: RegisteredAgentType }>
  | Readonly<{ status: "checking" | "none" }>;

const NONE: FirstHostedType = { status: "none" };
const CHECKING: FirstHostedType = { status: "checking" };

/** The hosted type that can make the owner's first agent now: one whose
 * provider greets first agents, can tell a new customer's first join, can
 * choose a new agent's settings, and is ready for this account. A provider
 * still checking may become ready; any other leaves first setup manual. */
export function firstHostedType(
  types: readonly RegisteredAgentType[],
): FirstHostedType {
  let checking = false;
  for (const type of types) {
    if (
      !type.remote?.welcome?.firstJoin ||
      !type.provider ||
      !type.startingConfig
    )
      continue;
    const { readiness } = type.provider.snapshot();
    if (readiness === "ready") return { status: "ready", type };
    if (readiness === "checking") checking = true;
  }
  return checking ? CHECKING : NONE;
}

/** A first agent's starting settings on `type`: what its creation form would
 * suggest. Its onboarding comes from its provider's greeting. */
export function firstAgentConfig(
  type: RegisteredAgentType,
  signal: AbortSignal,
) {
  return (
    type.startingConfig?.(signal) ??
    Promise.reject(new Error(`${type.title} can’t set up an agent by itself.`))
  );
}
