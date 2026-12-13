import { useEffect, useMemo, useSyncExternalStore } from "react";
import { RobotIcon } from "../../shared/design-system/icons";
import { useIdentityNames } from "../identity-names/react";
import type { Profile } from "../relay/contracts";
import { useProfileGeneration } from "../relay/react";
import type { ComposerSession } from "./composer-session";
import styles from "./OutsideMentions.module.css";

const noSubscribe = () => () => {};
const emptyKeys = "";
const emptyProfiles: ReadonlyMap<string, Profile> = new Map();

/**
 * Agents tagged in the draft whose attested owner is not the viewer. Buzz only
 * delivers mentions to an agent from its owner (and the owner's sibling agents
 * or workflows), so tagging someone else's agent won't wake it. Nothing to
 * decide: a calm status strip matching OutsideReferenceNotice.
 */
export function OtherOwnerAgentNotice({
  session,
  people,
}: {
  session: Pick<ComposerSession, "viewer" | "profiles" | "names">;
  people: readonly { pubkey: string; name: string }[];
}) {
  const { profiles, viewer } = session;
  const resolveName = useIdentityNames(session.names);
  const candidates = useMemo(
    () =>
      people.filter(
        (person, index) =>
          person.pubkey !== viewer &&
          people.findIndex((item) => item.pubkey === person.pubkey) === index,
      ),
    [people, viewer],
  );
  // Read attested owners via useSyncExternalStore so the strip updates as soon
  // as NIP-OA verification settles without polling.
  const ownerPairs = useSyncExternalStore(
    profiles.owner && candidates.length ? profiles.subscribe : noSubscribe,
    () => {
      if (!profiles.owner || !candidates.length) return emptyKeys;
      return candidates
        .flatMap((person) => {
          const owner = profiles.owner?.(person.pubkey);
          return owner && owner !== viewer ? [`${person.pubkey}=${owner}`] : [];
        })
        .join(",");
    },
    () => emptyKeys,
  );
  const owned = useMemo(() => {
    if (!ownerPairs) return [];
    const byKey = new Map(candidates.map((person) => [person.pubkey, person]));
    return ownerPairs.split(",").flatMap((pair) => {
      const [pubkey, owner] = pair.split("=") as [string, string];
      const person = byKey.get(pubkey);
      return person && owner ? [{ ...person, owner }] : [];
    });
  }, [candidates, ownerPairs]);

  const ownerKeysJoined = useMemo(
    () => [...new Set(owned.map((item) => item.owner))].join(","),
    [owned],
  );
  const profileGeneration = useProfileGeneration(profiles);
  useEffect(() => {
    void profileGeneration;
    if (!ownerKeysJoined) return;
    void profiles
      .ensure?.(ownerKeysJoined.split(","), "background")
      .catch(() => {});
  }, [profiles, ownerKeysJoined, profileGeneration]);

  // Subscribe only while there are other-owned agents to name.
  const snapshot = useSyncExternalStore(
    ownerKeysJoined ? profiles.subscribe : noSubscribe,
    ownerKeysJoined ? () => profiles.snapshot() : () => emptyProfiles,
    () => emptyProfiles,
  );

  if (!owned.length) return null;

  return (
    <div
      role="status"
      className={`${styles.strip} text-body-sm`}
      aria-label="Agents owned by others"
      data-other-owner-agents=""
    >
      {owned.map((agent) => {
        const profile = snapshot.get(agent.owner);
        const raw =
          profile && !profile.nameIsFallback ? profile.name.trim() : "";
        const ownerName = raw ? resolveName(agent.owner, raw).trim() : "";
        return (
          <div
            key={agent.pubkey}
            className={styles.row}
            data-other-owner-agent={agent.pubkey}
          >
            <span className={styles.icon} aria-hidden="true">
              <RobotIcon size={16} />
            </span>
            <span className={styles.text}>
              <strong>{agent.name}</strong> is managed by{" "}
              {ownerName || "someone else"} and won't respond to your mention.
            </span>
          </div>
        );
      })}
    </div>
  );
}
