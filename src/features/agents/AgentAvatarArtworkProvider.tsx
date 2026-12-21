import type { ReactNode } from "react";
import { AvatarArtworkContext } from "../../shared/design-system/ui/Avatar";
import { ShouldFreezeContext } from "../../shared/design-system/ui/StillFrame";
import { agentAvatars } from "./avatar-packs";
import { useAvatarsStill } from "./PackedAgentAvatar";

const packsBySource = new Map(
  agentAvatars.flatMap((avatar) => [
    [avatar.url, avatar] as const,
    [avatar.preview, avatar] as const,
  ]),
);
function renderArtwork(src: string) {
  const avatar = packsBySource.get(src);
  return avatar ? (
    <img
      data-loaded="true"
      src={avatar.preview}
      alt=""
      style={{ width: "100%", height: "100%", objectFit: "contain" }}
    />
  ) : null;
}

/** Whether a picture may animate: one hosted elsewhere, or inline. The relay's
 * own never match, since their URLs are rewritten to the host's media route
 * before they reach an avatar, and small ones are served as stills. */
const mayMove = (src: string) =>
  /^(?:https:|data:image\/(?:gif|png|webp);)/.test(src);

/** Shared avatars stay static; the Agents page opts into animated artwork directly. */
export function AgentAvatarArtworkProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <AvatarArtworkContext value={renderArtwork}>
      <ShouldFreezeContext value={useAvatarsStill() ? mayMove : null}>
        {children}
      </ShouldFreezeContext>
    </AvatarArtworkContext>
  );
}
