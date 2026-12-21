import { useEffect, useState, useSyncExternalStore } from "react";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import {
  lifecycleOffer,
  ownerEvidence,
  type ChannelLifecycleSettings,
} from "../../features/relay/channel-lifecycle-protocol";

export type LifecycleSession = Pick<
  RelaySession,
  "viewer" | "profiles" | "channelLifecycle"
>;

/**
 * Lifecycle actions from the session's live channel state, ready when a
 * surface opens. Owner-agent evidence comes from the shared profile cache; a
 * missing owner profile is fetched in the background.
 *
 * Archive, Unarchive and Delete are also checked against the channel's
 * current roster, which the held state can predate (a viewer demoted by the
 * next authority during a handoff still holds the old role). The surface
 * shows them disabled (`checking`) until that answer arrives, and not at all
 * if it cannot be read. The check is one read for the one channel, when the
 * surface mounts (a menu mounts its items only when opened), never on a list
 * render. Confirmation rechecks again before sending.
 */
export function useLifecycleOffer(
  { viewer = "", profiles, channelLifecycle }: LifecycleSession,
  channel: ChannelSummary,
) {
  const owners = ownerEvidence(channel, viewer);
  const agentOwner = useSyncExternalStore(profiles.subscribe, () =>
    owners.some((key) => profiles.owner?.(key) === viewer),
  );
  const available = channelLifecycle.available;
  useEffect(() => {
    if (agentOwner || !available || !owners.length) return;
    // A clear, an eviction or a cancelled read drops owner evidence, so ask
    // again when either counter moves. A failed read asks again at the
    // directory's next change; nothing retries on a timer.
    const epoch = () =>
      `${profiles.generation?.() ?? 0}:${profiles.evictions?.() ?? 0}`;
    let asked = "";
    let failed = false;
    let live = true;
    const request = () => {
      asked = epoch();
      failed = false;
      const unnamed = profiles.unnamed?.();
      const missing = owners.filter(
        (key) => !profiles.event?.(key) && !unnamed?.has(key),
      );
      if (missing.length)
        profiles.ensure(missing, "background").catch(() => {
          failed = live;
        });
    };
    const stop = profiles.subscribe(() => {
      if (failed || epoch() !== asked) request();
    });
    request();
    return () => {
      live = false;
      stop();
    };
  }, [agentOwner, available, owners, profiles]);
  const offer = lifecycleOffer(channel, viewer, agentOwner);
  const privileged =
    !!offer && (offer.canArchive || offer.canUnarchive || offer.canDelete);
  const key = `${channel.id}:${!!channel.archived}:${channel.viewerRole}:${agentOwner}`;
  const [answer, setAnswer] = useState<{
    key: string;
    settings?: ChannelLifecycleSettings;
  }>();
  useEffect(() => {
    if (!available || !privileged) return;
    const controller = new AbortController();
    channelLifecycle.load(channel.id, controller.signal).then(
      (settings) => {
        if (!controller.signal.aborted) setAnswer({ key, settings });
      },
      () => {
        if (!controller.signal.aborted) setAnswer({ key });
      },
    );
    return () => controller.abort();
  }, [available, privileged, key, channel.id, channelLifecycle]);
  if (!offer) return undefined;
  const current = answer?.key === key ? answer : undefined;
  if (!privileged || !available) return { ...offer, checking: false };
  if (!current) return { ...offer, checking: true };
  const settings = current.settings;
  return {
    ...offer,
    canArchive: !!settings && offer.canArchive && settings.canArchive,
    canUnarchive: !!settings && offer.canUnarchive && settings.canUnarchive,
    canDelete: !!settings && offer.canDelete && settings.canDelete,
    checking: false,
  };
}
