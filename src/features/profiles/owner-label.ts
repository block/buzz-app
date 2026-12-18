/** The wording for an agent's verified owner, shared by the member list,
 * mention menu, agent profile and message bylines. */
export const YOUR_AGENT = "Your agent";
export const OWNER_SUFFIX = "’s agent";

export const agentOwnerLabel = (
  owner: string,
  viewer: string | undefined,
  ownerName: string,
) => (owner === viewer ? YOUR_AGENT : `${ownerName}${OWNER_SUFFIX}`);

/** The owner's real name, or undefined while only a fallback is known. */
export function knownOwnerName(
  profile:
    | { name?: string | undefined; nameIsFallback?: true | undefined }
    | undefined,
) {
  return (!profile?.nameIsFallback && profile?.name?.trim()) || undefined;
}
