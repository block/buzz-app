import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { RelaySession } from "../relay/session";
import type { ChannelMessage } from "../relay/contracts";
import type { ComposerSession } from "./composer-session";
import type { GroupHandles } from "./profile-mentions";

const idle = () => () => {};
const none = () => undefined;

type Session = RelaySession | ComposerSession;

// Only the directory: it exists only where the relay advertises group
// mentions, and it already leaves out handles two groups share.
function handlesOf(
  ids: readonly string[] | undefined,
  groups: readonly { id: string; handle: string }[] | undefined,
): ReadonlyMap<string, string> | undefined {
  if (!ids?.length) return undefined;
  const handles = new Map<string, string>();
  for (const id of ids) {
    const handle = groups?.find((group) => group.id === id)?.handle;
    if (handle) handles.set(id, handle);
  }
  return handles.size ? handles : undefined;
}

/** The session's mentionable-group directory, read once something shown names
 * a group (`needed`): a composer that only opened doesn't read it. The @
 * picker reads it for itself. */
export function useGroupDirectory(
  session: Session | undefined,
  needed: boolean,
) {
  const directory = needed ? session?.groupMentions : undefined;
  useEffect(() => {
    void directory?.ensure();
  }, [directory]);
  return directory;
}

/** `row` with the handles `useGroupHandles` would give it now, for code that
 * reads a message's names outside a render, so Copy and Edit bind what chat
 * shows. */
export function withGroupHandles(
  row: ChannelMessage,
  session: Session | undefined,
): ChannelMessage & GroupHandles {
  const groupHandles = handlesOf(
    row.mentionGroups,
    session?.groupMentions?.snapshot().groups,
  );
  return groupHandles ? { ...row, groupHandles } : row;
}

/** The handles of the mentionable groups a row's signed `g` tags name, from
 * the session's mentionable-group directory and the groups the reader is in.
 * A group known by neither stays text. */
export function useGroupHandles(
  session: Session | undefined,
  ids: readonly string[] | undefined,
): ReadonlyMap<string, string> | undefined {
  const directory = useGroupDirectory(session, !!ids?.length);
  const snapshot = directory ? () => directory.snapshot().groups : none;
  const groups = useSyncExternalStore(
    directory?.subscribe ?? idle,
    snapshot,
    snapshot,
  );
  return useMemo(() => handlesOf(ids, groups), [ids, groups]);
}
