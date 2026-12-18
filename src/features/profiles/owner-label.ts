/** The wording for an agent's verified owner, shared by the member list,
 * mention menu, agent profile and message bylines. */
export const MANAGED_BY = "Managed by";

export const managedByLabel = (ownerName: string) =>
  `${MANAGED_BY} ${ownerName}`;

export const ownerNameLabel = (ownerName: string, isViewer: boolean) =>
  isViewer ? `${ownerName} (you)` : ownerName;

export const agentOwnerLabel = (
  owner: string,
  viewer: string | undefined,
  ownerName: string,
) => (owner === viewer ? "Your agent" : `${ownerName}’s agent`);

/** The owner's real name, or undefined while only a fallback is known. */
export function knownOwnerName(
  profile:
    | { name?: string | undefined; nameIsFallback?: true | undefined }
    | undefined,
) {
  return (!profile?.nameIsFallback && profile?.name?.trim()) || undefined;
}
