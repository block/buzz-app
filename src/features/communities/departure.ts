import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { requestLeave, type LeaveOutcome } from "./api";
import { RelayPolicyError } from "./destination";
import type { PurgeFailure } from "./device-state";
import type { Communities, Membership } from "./service";

type Translate = (
  message: MessageDescriptor,
  values?: Record<string, unknown>,
) => string;

export class CommunityDepartureError extends Error {
  constructor(
    readonly phase: "relay" | "device",
    readonly reason: unknown,
    readonly outcome?: LeaveOutcome,
  ) {
    super(reason instanceof Error ? reason.message : String(reason), {
      cause: reason,
    });
  }
}

export type DeviceRemovalResult = Readonly<{
  membership: Membership;
  wasSelected: boolean;
  residue: readonly PurgeFailure[];
}>;
export type CommunityLeaveResult = DeviceRemovalResult &
  Readonly<{ outcome: LeaveOutcome }>;

async function forgetCommunityOnDevice(
  communities: Communities,
  membership: Membership,
  purge: boolean,
): Promise<DeviceRemovalResult> {
  const wasSelected = communities.snapshot().selected === membership.id;
  const residue = await communities.leave(membership.id, { purge });
  return { membership, wasSelected, residue };
}

export async function removeCommunityFromDevice(
  communities: Communities,
  membership: Membership,
): Promise<DeviceRemovalResult> {
  try {
    return await forgetCommunityOnDevice(communities, membership, true);
  } catch (error) {
    throw new CommunityDepartureError("device", error);
  }
}

/** Publishes first. Local cleanup starts only after the relay has settled the
 * membership, reported it absent, or denied the viewer as banned. */
export async function leaveCommunity(
  communities: Communities,
  membership: Membership,
): Promise<CommunityLeaveResult> {
  const viewer = communities.snapshot().viewer;
  let outcome: LeaveOutcome;
  try {
    outcome = await requestLeave(membership.id);
  } catch (error) {
    throw new CommunityDepartureError("relay", error);
  }
  try {
    if (communities.snapshot().viewer !== viewer)
      throw new Error("Account changed before device cleanup");
    return {
      ...(await forgetCommunityOnDevice(
        communities,
        membership,
        // A banned viewer remains a relay member and may regain access later.
        outcome !== "access-revoked",
      )),
      outcome,
    };
  } catch (error) {
    throw new CommunityDepartureError("device", error, outcome);
  }
}

export type DepartureIntent = "leave" | "remove";
export type Departure =
  | (DeviceRemovalResult & Readonly<{ intent: "remove" }>)
  | (CommunityLeaveResult & Readonly<{ intent: "leave" }>);

/** Runs the chosen departure. Removal never contacts the relay, so it stays
 * available for a community whose relay can no longer be reached. */
export async function departCommunity(
  communities: Communities,
  membership: Membership,
  intent: DepartureIntent,
): Promise<Departure> {
  return intent === "remove"
    ? { intent, ...(await removeCommunityFromDevice(communities, membership)) }
    : { intent, ...(await leaveCommunity(communities, membership)) };
}

/** The notice for a finished departure and its toast tone. Removal only
 * follows a leave its relay never settled, which may still have applied, so
 * the notice cannot claim the membership is unchanged. */
export function departedText(
  t: Translate,
  name: string,
  departure: Departure,
): [string, "success" | "info"] {
  const residue = departure.residue.length > 0;
  if (departure.intent === "remove") {
    const removed = t(
      msg`${name} was removed from this device. Its relay didn’t confirm the leave, so you may still be a member.`,
      { name },
    );
    return [
      residue
        ? `${removed} ${t(msg`Some saved data couldn’t be cleared.`)}`
        : removed,
      "success",
    ];
  }
  return [
    leftCommunityText(t, name, departure.outcome, residue),
    departure.outcome === "left" ? "success" : "info",
  ];
}

/** Once the relay accepts a leave, a device persistence failure has different
 * recovery copy from a request it never settled. */
export function departureFailureText(
  t: Translate,
  name: string,
  intent: DepartureIntent,
  error: unknown,
) {
  const departure =
    error instanceof CommunityDepartureError ? error : undefined;
  if (intent === "remove")
    return deviceRemovalFailureText(t, name, departure?.reason ?? error);
  return departure?.phase === "device"
    ? leaveCleanupFailureText(t, name, departure.reason, departure.outcome)
    : leaveCommunityFailureText(t, name, departure?.reason ?? error);
}

export function removedFromDeviceText(
  t: Translate,
  name: string,
  residue: boolean,
) {
  const result = t(
    msg`${name} was removed from this device. Your membership wasn’t changed. You can add it again later.`,
    { name },
  );
  return residue
    ? `${result} ${t(msg`Some saved data couldn’t be cleared.`)}`
    : result;
}

/** What the relay settled, plus whether any saved data outlived the purge. */
export function leftCommunityText(
  t: Translate,
  name: string,
  outcome: LeaveOutcome,
  residue: boolean,
) {
  const settled =
    outcome === "already-absent"
      ? t(
          msg`You were no longer a member of ${name}, so it was removed from this device.`,
          { name },
        )
      : outcome === "access-revoked"
        ? t(
            msg`You’re currently banned from ${name}, so the leave was refused. It was removed from this device and can be added again by its URL if access is restored.`,
            { name },
          )
        : t(msg`Left ${name}.`, { name });
  return residue
    ? `${settled} ${t(msg`Some saved data couldn’t be cleared.`)}`
    : settled;
}

export function deviceRemovalFailureText(
  t: Translate,
  name: string,
  error: unknown,
) {
  if (error instanceof RelayPolicyError) return error.message;
  // Strip the trailing period before interpolation: the Lingui macro captures
  // the template values, and I18n._ prefers the descriptor's captured values
  // over call-time ones, so overriding an interpolated placeholder here would
  // be silently shadowed.
  const reason = (
    wordsOf(error instanceof Error ? error.cause : undefined) || wordsOf(error)
  ).replace(/\.$/, "");
  return reason
    ? t(msg`Couldn’t remove ${name} from this device (${reason}). Try again.`, {
        name,
      })
    : t(msg`Couldn’t remove ${name} from this device. Try again.`, { name });
}

/** The relay has answered; only the device record failed before it changed. */
export function leaveCleanupFailureText(
  t: Translate,
  name: string,
  error: unknown,
  outcome: LeaveOutcome = "left",
) {
  const reason = (
    wordsOf(error instanceof Error ? error.cause : undefined) || wordsOf(error)
  ).replace(/\.$/, "");
  const details = reason ? ` (${reason})` : "";
  if (outcome === "already-absent")
    return t(
      msg`The relay no longer had a membership for ${name}, but this device couldn’t finish removing it${details}. Try again.`,
      { name, details },
    );
  if (outcome === "access-revoked")
    return t(
      msg`The leave was refused because you’re currently banned from ${name}, and this device couldn’t finish removing it${details}. Try again.`,
      { name, details },
    );
  return t(
    msg`Left ${name}, but this device couldn’t finish cleaning up${details}. Leave it again to finish.`,
    { name, details },
  );
}

const OWNER_REFUSAL = "invalid: relay owner cannot leave";

/** A leave the relay never settled, other than refusing its owner: the
 * membership may stand, but the device can still forget the community. */
export function leaveUnsettled(error: unknown) {
  return (
    error instanceof CommunityDepartureError &&
    error.phase === "relay" &&
    !(error.reason instanceof RelayPolicyError) &&
    error.message !== OWNER_REFUSAL
  );
}

export function leaveCommunityFailureText(
  t: Translate,
  name: string,
  error: unknown,
) {
  if (error instanceof RelayPolicyError) return error.message;
  const reason = error instanceof Error ? error.message : "";
  if (reason === OWNER_REFUSAL)
    return t(msg`The relay owner can’t leave ${name}.`, { name });
  return t(msg`Couldn’t leave ${name}. Check your connection and try again.`, {
    name,
  });
}

const wordsOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "";
