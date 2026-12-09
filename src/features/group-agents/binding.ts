import { eventDto, hasEventProof, type RelayEvent } from "../relay/events";

const publicKey = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export const GROUP_BINDING_RECEIPT_KIND = 39011;

export type GroupAddress = Readonly<{ relay: string; group: string }>;

export function groupAddress({ relay, group }: GroupAddress) {
  return `39000:${relay}:${group}`;
}

export function canManageGroupAgents(role: string | undefined) {
  return role === "owner" || role === "admin" || role === "member";
}

function singleTag(tags: readonly string[][], name: string) {
  const matches = tags.filter(([key]) => key === name);
  return matches.length === 1 ? matches[0]?.[1] : undefined;
}

/** The event must have passed the relay transport's signature check or eventDto. */
export function activeGroupBinding(event: RelayEvent, owner: GroupAddress) {
  if (
    !hasEventProof(event) ||
    event.kind !== GROUP_BINDING_RECEIPT_KIND ||
    event.pubkey !== owner.relay
  )
    return;
  const { tags } = event;
  const fields = receiptIdentity(tags);
  if (!fields) return;
  const required = {
    p: fields.pubkey,
    owner: "group",
    a: groupAddress(owner),
    state: "active",
  };
  if (
    !Object.entries(required).every(
      ([key, value]) => singleTag(tags, key) === value,
    )
  )
    return;
  return { ...fields, group: owner.group };
}

function receiptIdentity(tags: readonly string[][]) {
  const pubkey = singleTag(tags, "d") ?? "";
  const binding = singleTag(tags, "binding") ?? "";
  const revision = Number(singleTag(tags, "rev"));
  if (!publicKey.test(pubkey) || !uuid.test(binding)) return;
  if (!Number.isSafeInteger(revision) || revision < 1) return;
  return { pubkey, binding, revision };
}

export function confirmGroupBinding(
  receipt: unknown,
  owner: GroupAddress,
  pubkey: string,
) {
  if (typeof receipt !== "string")
    throw new Error("The agent's group ownership could not be verified.");
  const binding = activeGroupBinding(eventDto(JSON.parse(receipt)), owner);
  if (!binding || binding.pubkey !== pubkey)
    throw new Error("The agent's group ownership could not be verified.");
  return binding;
}

export function groupBindingRequest(
  owner: GroupAddress,
  community: string,
  pending: { id: string; pubkey: string },
) {
  if (!publicKey.test(pending.pubkey) || !uuid.test(pending.id))
    throw new Error("The provider returned an invalid pending agent.");
  const endpoint = new URL("/agent-bindings", community);
  endpoint.protocol = "https:";
  return {
    kind: 24246,
    content: "",
    tags: [
      ["op", "bind"],
      ["p", pending.pubkey],
      ["a", groupAddress(owner)],
      ["u", endpoint.href],
      ["ref", pending.id],
    ],
    created_at: Math.floor(Date.now() / 1000),
  };
}
