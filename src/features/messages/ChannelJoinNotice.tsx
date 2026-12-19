import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ChannelLifecycleCapability } from "../relay/channel-lifecycle";
import { ChannelLifecycleUnconfirmed } from "../relay/channel-lifecycle";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./Messages.module.css";

// The place prop is a logic key; its display word is localized separately.
const PLACE_WORDS = { chat: msg`chat`, channel: msg`channel` } as const;

/** Archived and read-only channels share the public preview's lower notice.
 * Public previews offer Join; the admission role determines whether joining enables composition.
 * Confirmed membership can unmount this notice before its run settles, so the
 * page records the join intent when the run starts, not when it resolves. */
export function ChannelJoinNotice({
  channelId,
  ready = true,
  showArchivedWhileLoading = false,
  lifecycle,
  joinable,
  guest = false,
  archived = false,
  place = "channel",
  joinRole,
  onJoin,
  onHeightChange,
  archivedMessage,
  children,
}: {
  channelId: string;
  ready?: boolean;
  showArchivedWhileLoading?: boolean;
  lifecycle?: ChannelLifecycleCapability | undefined;
  joinable: boolean;
  guest?: boolean;
  archived?: boolean;
  place?: "chat" | "channel";
  joinRole?: "member" | "guest" | undefined;
  onJoin(): void;
  onHeightChange?(height: number): void;
  archivedMessage?: string | undefined;
  /** The host owns archive recovery and its confirmation. */
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const placeWord = t(PLACE_WORDS[place]);
  const notice = useRef<HTMLElement>(null);
  const [revealedChannel, setRevealedChannel] = useState<string>();
  const visible =
    (archived && showArchivedWhileLoading) ||
    ready ||
    revealedChannel === channelId;
  useEffect(() => {
    if (ready) setRevealedChannel(channelId);
  }, [ready, channelId]);
  useLayoutEffect(() => {
    const element = notice.current;
    if (!element || !onHeightChange) return;
    const measure = () =>
      onHeightChange(Math.ceil(element.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [onHeightChange]);
  const [state, setState] = useState<{ channelId: string; error?: string }>();
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const pending = state?.channelId === channelId && state.error === undefined;
  const error = state?.channelId === channelId ? state.error : undefined;
  const join = () => {
    if (!lifecycle || pending) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setState({ channelId });
    onJoin();
    lifecycle.run("join", channelId, current.signal).then(
      () => {
        if (!current.signal.aborted) setState(undefined);
      },
      (reason: unknown) => {
        if (current.signal.aborted) return;
        setState({
          channelId,
          error:
            reason instanceof ChannelLifecycleUnconfirmed
              ? t`Join may have taken effect, but it is not confirmed yet. Try again to check.`
              : reason instanceof Error
                ? reason.message
                : t`Couldn’t join this ${placeWord}.`,
        });
      },
    );
  };
  const readOnly = guest || joinRole === "guest";
  const canJoin = !archived && !guest && joinable && !!lifecycle?.available;
  return (
    <section
      ref={notice}
      aria-label={
        archived
          ? t`Archived ${placeWord}`
          : readOnly
            ? t`Read-only ${placeWord}`
            : place === "chat"
              ? t`Chat preview`
              : t`Channel preview`
      }
      aria-hidden={!visible}
      inert={!visible}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center p-3"
    >
      <div
        key={channelId}
        data-ready={visible}
        className={`${styles.channelJoinSurface} pointer-events-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 p-1.5`}
      >
        <p
          className={`max-w-md px-2 text-center text-body-sm text-subtle${archived && archivedMessage ? " my-2" : ""}`}
        >
          {archived
            ? (archivedMessage ?? t`This ${placeWord} is archived`)
            : readOnly
              ? joinRole === "guest"
                ? canJoin
                  ? t`This ${placeWord} is read-only. Join to keep it in your sidebar and appear as a viewer.`
                  : t`This ${placeWord} is read-only`
                : t`Read-only access`
              : canJoin
                ? t`Join ${placeWord} to send messages`
                : t`You’re previewing this ${placeWord}`}
        </p>
        {canJoin && (
          <Button
            size="sm"
            variant="prominent"
            loading={pending}
            onClick={join}
          >
            {t`Join`}
          </Button>
        )}
        {archived && children}
        {canJoin && error && (
          <p
            className="max-w-sm basis-full px-2 pb-1 text-body-sm text-danger"
            role="alert"
          >
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
