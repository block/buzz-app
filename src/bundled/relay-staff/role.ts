import type { EventData } from "../../features/relay/events";
import { communityFromScope } from "../../features/relay/gifs";
import type { RelayData, RelaySnapshot } from "../../features/relay/service";
import type { StaffTarget } from "./staff";

/** NIP-SR: the relay's signed statement of the viewer's own staff role. */
const STAFF_ROLE_KIND = 39012;

/**
 * True only when the community relay says the signer is not staff. An older
 * relay, a lost connection or any other answer is not a no: the admin host's
 * probe decides then.
 */
export async function relayDeniesStaff(
  relay: RelayData,
  target: StaffTarget,
): Promise<boolean> {
  const connection = relay.snapshot();
  if (!isConnectedAs(connection, target)) return false;
  const { session } = connection;
  try {
    const [event, ...others] = await session.readRemote([
      { kinds: [STAFF_ROLE_KIND], "#p": [target.signer], limit: 1 },
    ]);
    return (
      !!event &&
      !others.length &&
      isRoleOf(event, target.signer, session.relayAuthor) &&
      JSON.parse(event.content).role === null
    );
  } catch {
    return false;
  }
}

const isConnectedAs = (
  { status, viewer, scope }: RelaySnapshot,
  { relay, signer }: StaffTarget,
) =>
  status === "ready" &&
  viewer === signer &&
  communityFromScope(scope ?? "") === relay;

const isRoleOf = (event: EventData, signer: string, relayAuthor?: string) =>
  event.kind === STAFF_ROLE_KIND &&
  event.pubkey === relayAuthor &&
  names(event, "d", signer) &&
  names(event, "p", signer);

const names = (event: EventData, tag: string, signer: string) => {
  const values = event.tags.filter(([name]) => name === tag);
  return values.length === 1 && values[0]?.[1] === signer;
};
