import {
  createContext,
  useContext,
  useLayoutEffect,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { RobotIcon } from "../../shared/design-system/icons";
import { profileTarget } from "../profiles/target";
import styles from "./Messages.module.css";

/** A message row offers its group to a preview drawn under it for the row's
 * own sender. Such a preview is the group's next row, as a second message
 * from that sender would be. */
export type MessageGroup = Readonly<{
  /** The row's own avatar control, which opens its sender's profile. */
  avatar: ReactNode;
  /** The preview shows now, so the row stacks onto it. Returns its leave,
   * which is given the control that had keyboard focus in the avatar the
   * preview drew, if one had. A preview that stops or starts ending the
   * group leaves and joins again. */
  join(): (avatarFocus: Element | undefined) => void;
  /** Whether that focus is still where the preview that left had it. The
   * preview that draws the group's avatar next asks, and focuses its copy. */
  takeAvatarFocus(): boolean;
  /** The row draws its own avatar although the preview is joined: keyboard
   * focus is on it, or in its profile preview. The group has one avatar, so
   * the preview draws none until that focus leaves. */
  holdsAvatar: boolean;
}>;
export const MessageGroupContext = createContext<MessageGroup | undefined>(
  undefined,
);

/** Incoming message geometry for work that has not published a response yet. */
export function AgentResponsePreview({
  name,
  pubkey,
  picture,
  participants = [],
  layout = "timeline",
  children,
  stackPrevious: stacked = false,
  continues,
  stackNext = false,
  bylineHint,
  canOpenProfile,
  openProfile,
}: {
  bylineHint?: ReactNode;
  stackPrevious?: boolean;
  /** This preview is under a message of the sender it names, in a row that
   * offers its group. It continues that group: no byline, the spacing of a
   * stacked message, and the group's avatar where bubbles end a group.
   * While `live` the message stacks onto it; `leaving`, the message is whole
   * again, with its avatar, and this keeps its spacing until it is gone. */
  continues?: "live" | "leaving" | undefined;
  /** Another preview continues the same group below this one. */
  stackNext?: boolean | undefined;
  name: string;
  pubkey: string;
  picture?: string | undefined;
  participants?: readonly {
    id: string;
    name: string;
    picture?: string | undefined;
  }[];
  layout?: "timeline" | "thread" | "continuation" | undefined;
  children: ReactNode;
  canOpenProfile?: ((target: string) => boolean) | undefined;
  openProfile?: ((target: string) => boolean) | undefined;
}) {
  // Every group's avatar sits on its first row; a continuation keeps only
  // the label, which names the row while its byline is omitted.
  const offered = useContext(MessageGroupContext);
  const group = continues ? offered : undefined;
  const stackPrevious = stacked || !!group;
  const hiddenAvatar = stackPrevious;
  const join = continues === "live" ? group?.join : undefined;
  useLayoutEffect(() => {
    if (!join) return;
    const leave = join();
    return () => leave(undefined);
  }, [join]);
  const avatars: typeof participants = participants.length
    ? participants.slice(0, 3)
    : [{ id: pubkey, name, picture }];
  const profileClick = (id: string) => {
    const target = profileTarget(id, { agent: true });
    if (!target || !openProfile || !canOpenProfile?.(target)) return undefined;
    return (event: MouseEvent<HTMLElement>) => {
      // WebKit does not focus a button on pointer click. The panel uses that
      // focus to return to the opener when it closes.
      event.currentTarget.focus({ preventScroll: true });
      openProfile(target);
    };
  };
  // These buttons open a profile, not the activity. They opt out of the
  // activity focus handoff, so focus leaving a retired bubble lands on the
  // next activity bubble, not on the name or portrait above it.
  const nameClick = profileClick(pubkey);
  const Author = nameClick ? "button" : "span";
  const portraits = avatars.map((agent) => ({
    ...agent,
    onClick: hiddenAvatar ? undefined : profileClick(agent.id),
  }));
  return (
    <div
      className={styles.message}
      data-stack-previous={stackPrevious || undefined}
      data-stack-next={(group && stackNext) || undefined}
      data-layout={layout}
      data-agent-response-preview=""
      data-continues-message={group ? "" : undefined}
    >
      <span className={styles.messageGutter} />
      <div className={styles.messageBody}>
        <div className={styles.messageContent}>
          <div className={hiddenAvatar ? "sr-only" : styles.messageAvatar}>
            <span
              className={styles.agentAvatarGroup}
              data-count={Math.max(1, Math.min(participants.length, 3))}
              {...(portraits.some((agent) => agent.onClick)
                ? {}
                : {
                    role: "img",
                    "aria-label": participants.length
                      ? participants.map((agent) => agent.name).join(", ")
                      : name,
                  })}
            >
              {portraits.map(({ onClick, ...agent }) => {
                const Portrait = onClick ? "button" : "span";
                return (
                  <Portrait
                    key={agent.id}
                    type={onClick ? "button" : undefined}
                    className={`${styles.agentAvatarGroupItem}${onClick ? ` ${styles.agentProfileButton}` : ""}`}
                    data-buzz-ui={onClick ? "" : undefined}
                    data-focus-handoff-skip={onClick ? "" : undefined}
                    title={agent.name}
                    aria-label={
                      onClick ? `View ${agent.name} profile` : undefined
                    }
                    onClick={onClick}
                  >
                    <Avatar
                      src={agent.picture}
                      alt=""
                      fallback={agent.name}
                      shape="squircle"
                      size="fill"
                    />
                  </Portrait>
                );
              })}
            </span>
          </div>
          {!stackPrevious && (
            <div className={styles.messageHeader}>
              <div className={styles.byline}>
                <strong className={styles.author}>
                  <Author
                    type={nameClick ? "button" : undefined}
                    className={
                      nameClick
                        ? `${styles.agentProfileButton} ${styles.authorLink}`
                        : undefined
                    }
                    data-buzz-ui={nameClick ? "" : undefined}
                    data-focus-handoff-skip={nameClick ? "" : undefined}
                    onClick={nameClick}
                  >
                    <RobotIcon
                      aria-hidden="true"
                      className={styles.authorAgentIcon}
                    />
                    {name}
                  </Author>
                </strong>
                {bylineHint}
              </div>
            </div>
          )}
          <div className={styles.messageBubble}>{children}</div>
        </div>
      </div>
    </div>
  );
}
