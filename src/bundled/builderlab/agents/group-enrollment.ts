import { getEventHash } from "nostr-tools";
import {
  confirmGroupBinding,
  groupBindingRequest,
  type GroupAddress,
} from "../../../features/group-agents/binding";
import { requireGroupRole } from "../../../features/group-agents/community";
import { hasEventProof } from "../../../features/relay/events";
import type { RelaySession } from "../../../features/relay/session";
import {
  clearRegistration,
  registrationRequestWasRefused,
  type RegistrationIntent,
} from "./registration";

export type GroupEnrollment = Readonly<{
  session: RelaySession;
  owner: GroupAddress;
  community: string;
  name: string;
  signal: AbortSignal;
}>;

type EnrollmentRequest = (
  endpoint: "register-agent" | "attest-agent",
  body: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export async function enrollGroupAgent(
  input: GroupEnrollment,
  beginRegistration: () => RegistrationIntent,
  request: EnrollmentRequest,
) {
  const { session, owner, community, name, signal } = input;
  const sign = session.signGroupBinding;
  const viewer = session.viewer;
  if (!sign || !viewer)
    throw new Error("Group agent creation isn't available on this connection.");
  await requireGroupRole(session, owner, signal);
  const url = new URL(community);
  url.protocol = "wss:";
  signal.throwIfAborted();
  const intent = beginRegistration();
  const pending = await registerGroupAgent(request, intent, {
    agent_name: name,
    idempotency_key: intent.key,
    runtime: "AGENT_RUNTIME_KGOOSE",
    owner_group: { community: url.host, group_id: owner.group },
  });
  const template = groupBindingRequest(owner, url.href, pending);
  signal.throwIfAborted();
  const proof = await sign(template);
  if (
    !hasEventProof(proof) ||
    proof.id !== getEventHash({ ...template, pubkey: viewer })
  )
    throw new Error("The binding request wasn't signed by your Buzz identity.");
  signal.throwIfAborted();
  const attested = await request("attest-agent", {
    agent_pubkey: pending.pubkey,
    community_url: url.href,
    binding_request_json: JSON.stringify(proof),
  });
  const result = readAttestation(attested, owner, pending.pubkey);
  if (result.status === "active") clearRegistration(intent);
  return result;
}

const refusal = "The provider refused to register this group agent.";
const missingRole = "You need a current group role to create a shared agent.";
const unavailableRoster = "The group roster couldn't be verified. Try again.";
const registrationRefusals = new Map<unknown, string>([
  [2, refusal],
  ["REGISTER_AGENT_STATUS_FEATURE_DISABLED", refusal],
  [3, refusal],
  ["REGISTER_AGENT_STATUS_TOO_MANY_OPEN_REGISTRATIONS", refusal],
  [4, refusal],
  ["REGISTER_AGENT_STATUS_TOO_MANY_AGENTS", refusal],
  [5, refusal],
  ["REGISTER_AGENT_STATUS_IDEMPOTENCY_CONFLICT", refusal],
  [6, refusal],
  ["REGISTER_AGENT_STATUS_BESTIE_ALREADY_EXISTS", refusal],
  [7, missingRole],
  ["REGISTER_AGENT_STATUS_NOT_GROUP_MEMBER", missingRole],
  [8, unavailableRoster],
  ["REGISTER_AGENT_STATUS_ROSTER_UNAVAILABLE", unavailableRoster],
]);

async function registerGroupAgent(
  request: EnrollmentRequest,
  intent: RegistrationIntent,
  body: Record<string, unknown>,
) {
  let result: Record<string, unknown>;
  try {
    result = await request("register-agent", body);
  } catch (error) {
    if (registrationRequestWasRefused(error)) clearRefusedRegistration(intent);
    throw error;
  }
  const refused = registrationRefusals.get(result.status);
  if (refused) {
    clearRefusedRegistration(intent);
    throw new Error(refused);
  }
  if (
    (result.status !== 1 &&
      result.status !== "REGISTER_AGENT_STATUS_UNATTESTED") ||
    typeof result.agent_id !== "string" ||
    typeof result.agent_pubkey !== "string"
  )
    throw new Error(
      "Registration wasn't confirmed. Retry the same name to recover the original request.",
    );
  return { id: result.agent_id, pubkey: result.agent_pubkey };
}

function clearRefusedRegistration(intent: RegistrationIntent) {
  // A refusal of a replay can follow an earlier successful registration.
  if (!intent.replayed) clearRegistration(intent);
}

function readAttestation(
  attested: Record<string, unknown>,
  owner: GroupAddress,
  pubkey: string,
) {
  const status = attestationStatuses.get(attested.status);
  if (!status)
    throw new Error("The provider refused to activate this group agent.");
  return {
    ...confirmGroupBinding(attested.binding_receipt_json, owner, pubkey),
    status,
  };
}

const attestationStatuses = new Map<unknown, "pending" | "active">([
  [1, "active"],
  ["ATTEST_AGENT_STATUS_ACTIVE", "active"],
  [17, "pending"],
  ["ATTEST_AGENT_STATUS_BOUND_PENDING_ACTIVATION", "pending"],
]);
