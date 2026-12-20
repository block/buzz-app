// An agent as a card: its portrait large, its name, and one line about it.
// Pack avatars play their animation, and an uploaded animated GIF or WebP
// plays once in the large portrait while the card is pointed at; any other
// picture shows still.
import {
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { agentAvatars } from "../../features/agents/avatar-packs";
import { StarFilledIcon } from "../../shared/design-system/icons";
import { SurfaceButton } from "../../shared/design-system/ui/SurfaceButton";
import {
  type AvatarAnimationPlay,
  useAvatarAnimation,
  useAvatarPreview,
} from "../../features/profiles/use-avatar-preview";
import { ProfileBackdrop } from "../../features/profiles/ProfileBackdrop";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import styles from "./AgentCard.module.css";
import { PackedAgentAvatar } from "./PackedAgentAvatar";

type Portrayed = Readonly<{ name: string; picture?: string | undefined }>;

/** Static artwork shares the portrait's pack lookup and protected media path. */
export function useAgentPortraitSource(agent: Portrayed, community?: string) {
  const pack = agentAvatars.find((avatar) => avatar.url === agent.picture);
  const src = useAvatarPreview(
    pack ? "" : (agent.picture ?? ""),
    community,
    "small",
  );
  return { pack, src: pack?.preview ?? src };
}

/** An agent's picture: a pack avatar animates; any other shows through its
 * community's media access. An uploaded animated avatar plays once for each
 * `play` (large portraits, not lists or icons, since it is fetched full size),
 * and never when motion is reduced. */
export function AgentPortrait({
  agent,
  community,
  play,
  animation: shared,
}: {
  agent: Portrayed;
  community?: string | undefined;
  play?: number | undefined;
  /** A play its parent already runs, so the portrait and a backdrop behind
   * it share one copy and start and fade together. */
  animation?: AvatarAnimationPlay | undefined;
}) {
  const { pack, src } = useAgentPortraitSource(agent, community);
  const own = useAvatarAnimation(
    pack ? undefined : agent.picture,
    community,
    undefined,
    play,
  );
  const animation = shared ?? own;
  if (pack) return <PackedAgentAvatar avatar={pack} />;
  return (
    <Avatar
      src={src}
      animation={animation}
      alt=""
      fallback={agent.name}
      artworkSurface="transparent"
      size="fill"
      shape="squircle"
    />
  );
}

/** Cards share the profile header's decorative artwork and media access. */
export function AgentCardBackdrop({
  agent,
  community,
}: {
  agent: Portrayed;
  community?: string | undefined;
}) {
  const pack = agentAvatars.find((avatar) => avatar.url === agent.picture);
  const src = useAvatarPreview(
    pack ? "" : (agent.picture ?? ""),
    community,
    "small",
  );
  const backdrop = pack?.preview ?? src;
  if (!backdrop) return null;
  return (
    <>
      <ProfileBackdrop src={backdrop} />
      <span className={styles.grain} aria-hidden="true" />
    </>
  );
}

export function AgentCard({
  agent,
  community,
  detail,
  icon,
  isBestie,
  celebrateBestie,
  onBestieCelebrated,
  children,
  menu,
  ...props
}: Omit<ComponentProps<"div">, "className" | "children"> & {
  /** Marks the explicitly saved Bestie without adding another card action. */
  isBestie?: boolean;
  celebrateBestie?: boolean;
  onBestieCelebrated?: (() => void) | undefined;
  agent: Portrayed;
  community?: string | undefined;
  /** One line under the name, such as its model. */
  detail?: ReactNode;
  icon?: ReactNode;
  /** Actions below the detail. */
  children?: ReactNode;
  menu?: ReactNode;
}) {
  const [play, point] = usePlayWhilePointedAt(props);
  return (
    <div {...props} {...point} className={`${styles.card} ${styles.agentCard}`}>
      <AgentCardBackdrop agent={agent} community={community} />
      {isBestie && (
        <span
          className={`${styles.bestie} buzz-button`}
          data-variant="glass-clear"
          data-size="sm"
          aria-hidden="true"
          data-celebrating={celebrateBestie || undefined}
        >
          <span className="buzz-button-label">
            <span
              className={styles.bestieStars}
              data-accent="bee"
              data-color-mode="light"
            >
              <span
                className={styles.bestieStar}
                onAnimationEnd={(event) => {
                  if (event.target === event.currentTarget)
                    onBestieCelebrated?.();
                }}
              >
                <StarFilledIcon size={16} />
              </span>
              {celebrateBestie && (
                <>
                  <StarFilledIcon className={styles.bestieSpark} size={10} />
                  <StarFilledIcon className={styles.bestieSpark} size={9} />
                  <span
                    className={`${styles.bestieSpark} ${styles.bestieDot}`}
                  />
                  <span
                    className={`${styles.bestieSpark} ${styles.bestieDot}`}
                  />
                  <svg
                    className={`${styles.bestieSpark} ${styles.bestieTriangle}`}
                    viewBox="0 0 12 12"
                    aria-hidden="true"
                  >
                    <path
                      d="M5.1 1.5Q6 0 6.9 1.5L11 9Q12 11 10 11H2Q0 11 1 9Z"
                      fill="currentColor"
                    />
                  </svg>
                  <svg
                    className={`${styles.bestieSpark} ${styles.bestieTriangle}`}
                    viewBox="0 0 12 12"
                    aria-hidden="true"
                  >
                    <path
                      d="M5.1 1.5Q6 0 6.9 1.5L11 9Q12 11 10 11H2Q0 11 1 9Z"
                      fill="currentColor"
                    />
                  </svg>
                </>
              )}
            </span>
            Bestie
          </span>
        </span>
      )}
      {menu && <div className={styles.menu}>{menu}</div>}
      <span className={styles.portrait} aria-hidden="true">
        <AgentPortrait agent={agent} community={community} play={play} />
      </span>
      <span className={styles.identity}>
        <span className={`${styles.name} text-label`}>{agent.name}</span>
        {detail && (
          <span className={styles.detail}>
            {icon}
            <span className={styles.detailText}>{detail}</span>
          </span>
        )}
        {children && <span className={styles.actions}>{children}</span>}
      </span>
    </div>
  );
}

/** A card's portrait plays once each time a pointer arrives, or keyboard
 * focus does, and fades back as soon as both have left. Focus from a click
 * isn't a visit, so hovering again after one still plays. Touch has no hover,
 * so it never plays a card. */
function usePlayWhilePointedAt(
  props: Pick<
    ComponentProps<"div">,
    "onPointerEnter" | "onPointerLeave" | "onFocus" | "onBlur"
  >,
) {
  const [play, setPlay] = useState<number>();
  const hovered = useRef(false);
  const focused = useRef(false);
  // Every arrival is a new play, from frame one.
  const arrive = () => setPlay((visits) => (visits ?? 0) + 1);
  const leave = () => {
    if (!hovered.current && !focused.current) setPlay(undefined);
  };
  return [
    play,
    {
      onPointerEnter(event: PointerEvent<HTMLDivElement>) {
        props.onPointerEnter?.(event);
        // Removing a finished play from under a resting pointer makes WebKit
        // report a fresh enter; only a real arrival plays again.
        if (event.pointerType === "touch" || hovered.current) return;
        hovered.current = true;
        arrive();
      },
      onPointerLeave(event: PointerEvent<HTMLDivElement>) {
        props.onPointerLeave?.(event);
        hovered.current = false;
        leave();
      },
      onFocus(event: FocusEvent<HTMLDivElement>) {
        props.onFocus?.(event);
        const visible = event.target.matches(":focus-visible");
        if (visible === focused.current) return;
        focused.current = visible;
        if (visible) arrive();
        else leave();
      },
      onBlur(event: FocusEvent<HTMLDivElement>) {
        props.onBlur?.(event);
        if (event.currentTarget.contains(event.relatedTarget)) return;
        focused.current = false;
        leave();
      },
    },
  ] as const;
}

/** A team as a card: its first members' portraits overlapped, its name, and
 * who is on it. */
export function TeamCard({
  name,
  members,
  ...props
}: Omit<ComponentProps<typeof SurfaceButton>, "className" | "children"> & {
  name: string;
  members: readonly (Portrayed & { community?: string | undefined })[];
}) {
  return (
    <SurfaceButton {...props} type="button" className={styles.card}>
      <span className={styles.crew} aria-hidden="true">
        {members.slice(0, 3).map((member, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: members may share names; order is stable.
          <span key={index} className={styles.crewPortrait}>
            <AgentPortrait agent={member} community={member.community} />
          </span>
        ))}
      </span>
      <span className={`${styles.name} text-label`}>{name}</span>
      <span className={styles.detail}>
        <span className={styles.detailText}>
          {members.map((member) => member.name).join(", ") || "No members"}
        </span>
      </span>
    </SurfaceButton>
  );
}
