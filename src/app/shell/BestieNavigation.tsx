import {
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { agentAvatars } from "../../features/agents/avatar-packs";
import { identityPicture } from "../../shared/avatar-source";
import { bestieChat } from "../../bundled/bestie/chat";
import { bestieWords } from "../../bundled/bestie/words";
import { UnreadBadge } from "../../bundled/channels/UnreadBadge";
import channelStyles from "../../bundled/channels/Channels.module.css";
import { useAgentChoices } from "../../features/agents/use-choices";
import type { RegisteredPage } from "../../features/pages/service";
import {
  useProfileGeneration,
  useRelayConnection,
} from "../../features/relay/react";
import type { RelayData } from "../../features/relay/service";
import { useSavedAgentState } from "../../features/solo/default-agent";
import { pagePresentation } from "./presentation";
import { useAvatarPreview } from "../../features/profiles/use-avatar-preview";
import styles from "./BestieNavigation.module.css";
import {
  BESTIE_PAGE,
  BestieNavigationContext,
  BestieConversationContext,
  BestieTitleContext,
  type BestieMark,
} from "./bestie-context";

/** The account-saved Bestie as the shell shows it: the chosen agent, and
 * whether the creation prompt stands in for one. */
function useBestieChoice(pages: readonly RegisteredPage[], relay: RelayData) {
  const connection = useRelayConnection(relay);
  const { viewer, scope, session } = connection;
  const enabled =
    pages.some((page) => page.key === BESTIE_PAGE) &&
    !!viewer &&
    !!scope?.endsWith(`:${viewer}`);
  const active = enabled && connection.status === "ready";
  const savedState = useSavedAgentState(session, scope ?? "");
  const saved = savedState.agent;
  const choices = useAgentChoices(session, active, active);
  const agent = enabled
    ? choices.selectable.find((item) => item.pubkey === saved)
    : undefined;
  const prompt =
    !agent &&
    active &&
    savedState.read &&
    !savedState.error &&
    !saved &&
    choices.complete &&
    ["ready", "unavailable"].includes(choices.archives.status) &&
    !choices.archives.error &&
    !choices.error;
  const label = agent
    ? (agent.managedName ?? agent.name)
    : prompt
      ? CREATE_AGENT
      : undefined;
  return { connection, enabled, saved, choices, agent, label };
}

const CREATE_AGENT = "Create an agent";

/** In the first-agent rollout, the label the sidebar shows for Bestie's page,
 * which places its pin; otherwise undefined, and the page's title does. */
export function useBestieLabel(
  pages: readonly RegisteredPage[],
  relay: RelayData,
  rollout: boolean,
) {
  const { label } = useBestieChoice(pages, relay);
  return rollout ? (label ?? bestieWords(true).title) : undefined;
}

/** Shell projection of the account-saved Bestie and its existing exact DM. */
export function BestieNavigationProvider({
  pages,
  relay,
  rollout = false,
  children,
}: {
  pages: readonly RegisteredPage[];
  relay: RelayData;
  /** Whether the account is in the first-agent rollout, which names Bestie
   * "Your agent". */
  rollout?: boolean | undefined;
  children: ReactNode;
}) {
  const { connection, enabled, saved, choices, agent, label } = useBestieChoice(
    pages,
    relay,
  );
  const { viewer, session } = connection;
  // A failed source contributes no stale identity row, but the account choice
  // and exact verified DM still establish promotion. Complete evidence that the
  // agent is gone, or known archive evidence, releases it.
  const promoted =
    enabled &&
    saved &&
    !choices.archives.archived.includes(saved) &&
    (agent || choices.status !== "ready" || !choices.complete)
      ? saved
      : undefined;
  const channelId = useSyncExternalStore(
    session.channels.subscribeList,
    () => bestieChat(session.channels.list().channels, viewer, promoted)?.id,
  );
  const bestie = agent?.pubkey;
  const generation = useProfileGeneration(session.profiles);
  // Evictions also count cancelled background reads, so a cache shrink while
  // this read is pending asks again.
  const readEvictions = () => session.profiles.evictions?.() ?? 0;
  const evictions = useSyncExternalStore(
    session.profiles.subscribe,
    readEvictions,
    readEvictions,
  );
  useEffect(() => {
    void generation;
    void evictions;
    if (bestie)
      void session.profiles.ensure([bestie], "background").catch(() => {});
  }, [session, bestie, generation, evictions]);
  const profile = useSyncExternalStore(session.profiles.subscribe, () =>
    bestie ? session.profiles.snapshot().get(bestie) : undefined,
  );
  const picture = identityPicture(profile, agent?.avatar);
  const pack = agentAvatars.find((item) => item.url === picture);
  const preview = useAvatarPreview(
    pack ? "" : (picture ?? ""),
    connection.origin,
    "small",
    session.media,
  );
  const avatar = pack?.preview ?? preview;
  const detail = rollout ? "Your agent" : "Bestie";
  const mark: BestieMark | undefined = useMemo(
    () =>
      label === undefined
        ? undefined
        : agent
          ? { label, detail, avatar: { src: avatar, shape: "squircle" } }
          : { label, detail, placeholder: true },
    [agent, label, avatar, detail],
  );
  const conversation = useMemo(
    () => (channelId ? { session, channelId } : undefined),
    [session, channelId],
  );
  return (
    <BestieNavigationContext value={mark}>
      <BestieTitleContext value={rollout ? bestieWords(true).title : undefined}>
        <BestieConversationContext value={conversation}>
          {children}
        </BestieConversationContext>
      </BestieTitleContext>
    </BestieNavigationContext>
  );
}

export function BestieUnreadBadge({ pageKey }: { pageKey: string }) {
  const conversation = useContext(BestieConversationContext);
  if (pageKey !== BESTIE_PAGE || !conversation) return null;
  return (
    <span className={styles.badge} data-channel-indicators="">
      <span className={channelStyles.indicatorLayer}>
        <UnreadBadge
          session={conversation.session}
          channelId={conversation.channelId}
          dm
        />
      </span>
    </span>
  );
}

/** Decorate Bestie's navigation and search destination with its exact choice. */
export function usePagePresentation() {
  const bestie = useContext(BestieNavigationContext);
  const title = useContext(BestieTitleContext);
  const shown: Partial<BestieMark> | undefined =
    bestie ?? (title ? { label: title } : undefined);
  return (
    page: RegisteredPage,
  ): ReturnType<typeof pagePresentation> & Partial<BestieMark> => ({
    ...pagePresentation(page),
    ...(page.key === BESTIE_PAGE ? shown : undefined),
  });
}
