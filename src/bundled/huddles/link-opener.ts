import { buzzLinkTarget } from "../../features/navigation/buzz-links";
import type { Navigation } from "../../features/navigation/controller";
import {
  openJoinedLink,
  type JoinedLinks,
} from "../../features/navigation/joined-links";
import { openFromPanel } from "../../features/panels/opening-pane";
import type { RelayData } from "../../features/relay/service";

/** Opens a Buzz link from a Huddle: in its own community, from `pane`, or in
 * another of `joinedLinks` that it names. The Huddle window has neither. */
export const huddleLinkOpener =
  (relay: RelayData, navigation: Navigation) =>
  (url: string, pane?: "main" | "side", joinedLinks?: JoinedLinks) => {
    const { viewer, origin } = relay.snapshot();
    if (!viewer || !origin) return false;
    return openJoinedLink(joinedLinks, navigation, url, viewer, () => {
      const target = buzzLinkTarget(url, { viewer, communityOrigin: origin });
      if (!target) return false;
      openFromPanel(navigation, target, pane);
      return true;
    });
  };
