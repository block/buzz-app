import { TeamMentionAvatars } from "./TeamMentionAvatars";
import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTeamMentions } from "./use-team-mentions";
import {
  MENTION_ROWS,
  useAgentRecovery,
  useMentionChoices,
} from "./use-mention-choices";
import { useRecovery } from "../../features/relay/RecoveryNotice";
import type { ComposerCompletionProps } from "../../features/conversation/contracts";
import type { ComposerSession } from "../../features/messages/composer-session";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import {
  outsideMentionDetail,
  remoteMentionDetail,
} from "./mention-candidates";
import {
  directMessageAddsAgents,
  FixedDirectMessage,
  outsideMentionReferences,
} from "../../features/messages/mention-admission";
import { matchesMentionQuery, pendingMentionQuery } from "./mention-query";
import {
  channelMember,
  continuedMention,
  matchingMentions,
  withTeams,
} from "./mention-ranking";
import { resolveSpaceMention } from "./resolve-space-mention";
import {
  SelectedMentionContext,
  ToolbarAgentsContext,
} from "../../features/messages/selected-mention-context";
import { DraftMentionRoster } from "../../features/messages/draft-mention-roster";
import { mentionTerminator } from "../../features/messages/mention-draft";
import { chipLabel } from "../../features/messages/composer-token";
import { AgentsContext } from "../../features/agents/react";
import { avatarMedia } from "../../shared/avatar-source";
import {
  PROFILE_CACHE_BASE,
  profileRosterRoom,
} from "../../features/relay/budget";

// Demand bookkeeping only, not another profile cache. Missing names do not issue
// the same network request on every query keystroke; explicit retry remains available.
// `failed` outlives the per-keystroke mount: a failed read stays reported, with
// Retry, until a later read of those names succeeds or the demand resets.
type Demand = {
  generation: number | undefined;
  evictions: number | undefined;
  cancelledReads: number | undefined;
  limit: number | undefined;
  ids: Set<string>;
  state: NameReads;
};
type NameReads = {
  reading: ReadonlyMap<string, number>;
  failed: Set<string>;
};
const noNameReads: NameReads = { reading: new Map(), failed: new Set() };
const demands = new WeakMap<ComposerSession, Demand>();
const nameReadListeners = new WeakMap<ComposerSession, Set<() => void>>();
function demandStale(demand: Demand, profiles: ComposerSession["profiles"]) {
  // A shrink can cancel a read even if the limit returns to its previous value.
  // Cancellation invalidates demand before settle() absorbs cache evictions.
  if (
    demand.generation !== profiles.generation?.() ||
    demand.cancelledReads !== profiles.cancelledReads?.()
  )
    return true;
  // Keep joining an active read until a shrink actually cancels it. A
  // transient reservation must not replace the batch before cancellation.
  if (demand.state.reading.size > 0) return false;
  return (
    demand.limit !== profiles.limit?.() ||
    demand.evictions !== profiles.evictions?.()
  );
}
function currentDemand(session: ComposerSession) {
  const demand = demands.get(session);
  return demand && !demandStale(demand, session.profiles) ? demand : undefined;
}
/** The same roster allowance drives first publication and admission. */
function unaskedMemberNames(
  session: ComposerSession,
  demand: Demand | undefined,
  members: readonly string[],
) {
  const limit = profileRosterRoom(
    session.profiles.limit?.() ?? PROFILE_CACHE_BASE,
  );
  const asked = members.filter((id) => demand?.ids.has(id)).length;
  const unnamed = session.profiles.unnamed?.();
  return members
    .filter((id) => !demand?.ids.has(id) && !unnamed?.has(id))
    .slice(0, Math.max(0, limit - asked));
}
function settle(
  session: ComposerSession,
  demand: Demand,
  ids: readonly string[],
  failed: boolean,
) {
  // A reset demand starts over; its old outcome is stale.
  if (currentDemand(session) !== demand) return;
  const reading = new Map(demand.state.reading);
  const failures = new Set(demand.state.failed);
  for (const id of ids) {
    const count = reading.get(id) ?? 0;
    if (count > 1) reading.set(id, count - 1);
    else reading.delete(id);
    // A batch that failed may still have answered for some of its names.
    if (failed && !session.profiles.snapshot().has(id)) failures.add(id);
    else failures.delete(id);
  }
  // Don't restart on evictions from this read. At capacity, a page can trade
  // one roster name for another without making any room for the rest.
  if (reading.size === 0) demand.evictions = session.profiles.evictions?.();
  demand.state = { reading, failed: failures };
  for (const listener of nameReadListeners.get(session) ?? []) listener();
}
/** `@.name`: the same choices, picked as names that won't be notified. */
export function QuietMentionCompletion(props: ComposerCompletionProps) {
  return <MentionCompletion {...props} quiet />;
}
export function MentionCompletion({
  session,
  scope,
  channelId,
  threadRootId,
  inviteAgents,
  query,
  publish,
  quiet = false,
}: ComposerCompletionProps & { quiet?: boolean }) {
  // Demand outlives per-keystroke mounts; every admission and settlement
  // publishes, including a success that leaves no name in the cache.
  const nameReads = useSyncExternalStore(
    useCallback(
      (listener: () => void) => {
        const listeners = nameReadListeners.get(session) ?? new Set();
        nameReadListeners.set(session, listeners);
        listeners.add(listener);
        const unsubscribe = session.profiles.subscribe(listener);
        return () => {
          listeners.delete(listener);
          unsubscribe();
        };
      },
      [session],
    ),
    () => currentDemand(session)?.state ?? noNameReads,
  );
  const failedNames = nameReads.failed;
  // The host remounts this provider on every keystroke. One `@` token in one
  // composer is the chooser lifetime that keeps the last directory page.
  const model = useMentionChoices(
    session,
    channelId,
    inviteAgents,
    query.query,
    JSON.stringify(["inline", scope, channelId, threadRootId, query.start]),
    true,
    undefined,
    {
      namesLoading: (channel) => {
        const demand = currentDemand(session);
        const members = channel?.members ?? [];
        const named = session.profiles.snapshot();
        // A loaded name has nothing to wait for, though a read may include it.
        return [
          ...members.filter((id) => demand?.state.reading.has(id)),
          ...unaskedMemberNames(session, demand, members),
        ].some((id) => !named.has(id));
      },
    },
  );
  const { profiles, agents, channel, list, choices } = model;
  const recovery = useRecovery(session.recovery);
  const teams = useTeamMentions(
    session,
    channelId,
    inviteAgents,
    query.query,
    model,
  );
  const admitted =
    matchesMentionQuery(
      query.query,
      // Both rules need a name that starts with the query.
      [...matchingMentions(model.candidates, query.query), ...choices].flatMap(
        (c) => [...c.aliases, c.label],
      ),
    ) ||
    (teams.names.length > 0 && matchesMentionQuery(query.query, teams.names));
  useAgentRecovery(
    session,
    admitted &&
      (model.includeLegacy || teams.includeLegacy || !!agents.transient),
  );
  const selected = useContext(SelectedMentionContext);
  const toolbar = useContext(ToolbarAgentsContext);
  const roster = useContext(DraftMentionRoster);
  const community = useContext(AgentsContext);
  const draftRoster = roster?.recipients;
  const members = draftRoster?.map((p) => p.pubkey) ?? channel?.members ?? [];
  const memberKey = members.join(":");
  const readMemberKey =
    !draftRoster || channel?.channelType === "solo"
      ? (channel?.members ?? []).join(":")
      : "";
  // Failures stop reporting once another reader names the member, confirms
  // no profile, or membership changes.
  const error =
    failedNames.size > 0 &&
    readMemberKey
      .split(":")
      .filter(Boolean)
      .some(
        (key) =>
          failedNames.has(key) &&
          !profiles.has(key) &&
          !session.profiles.unnamed?.()?.has(key),
      );
  const parentAdmission = !!channel && channel.channelType !== "solo";
  // A DM adds the agents tagged in it; its people stay references.
  const fixed = useContext(FixedDirectMessage);
  const addsAgents = directMessageAddsAgents(session, channel, fixed);
  // The shared budget is append-only for this query, including late teams and
  // directory people. Neither source may displace an already displayed choice.
  const shown = useRef<{
    session: ComposerSession;
    key: string;
    ids: string[];
  }>(undefined);
  const [attempt, retry] = useState(0);
  const handledAttempt = useRef(0);
  useEffect(() => {
    // Profile notifications can invalidate demand without changing membership.
    void nameReads;
    if (draftRoster && channel?.channelType !== "solo") return;
    session.channels.ensureList();
    // An open channel reserves room for its whole roster (ConversationChannel).
    // The base stays free for names outside this roster.
    const cacheLimit = session.profiles.limit?.() ?? PROFILE_CACHE_BASE;
    const limit = profileRosterRoom(cacheLimit);
    let demand = currentDemand(session);
    if (!demand) {
      demand = {
        generation: session.profiles.generation?.(),
        evictions: session.profiles.evictions?.(),
        cancelledReads: session.profiles.cancelledReads?.(),
        limit: session.profiles.limit?.(),
        ids: new Set(),
        state: { reading: new Map(), failed: new Set() },
      };
      demands.set(session, demand);
      for (const listener of nameReadListeners.get(session) ?? []) listener();
    }
    const requested = demand.ids;
    // A member a completed read found no profile for stays known unnamed, so
    // reopening the menu does not read it again; Retry does.
    const roster = readMemberKey.split(":").filter(Boolean);
    const explicit = attempt !== handledAttempt.current;
    handledAttempt.current = attempt;
    const ids = explicit
      ? roster.slice(0, limit)
      : unaskedMemberNames(session, demand, roster);
    if (!ids.length) return;
    const reading = new Map(demand.state.reading);
    for (const id of ids) {
      requested.add(id);
      reading.set(id, (reading.get(id) ?? 0) + 1);
    }
    // Retry is explicit: a foreground read rereads known absences. Solo
    // names can hold Space, Enter and Tab, so read them ahead of background work.
    // The outcome belongs to the session's demand, not this keystroke's mount.
    const current = demand;
    current.state = {
      ...current.state,
      reading,
    };
    for (const listener of nameReadListeners.get(session) ?? []) listener();
    void session.profiles
      .ensure(
        ids,
        explicit || channel?.channelType === "solo"
          ? "foreground"
          : "background",
      )
      .then(
        () => settle(session, current, ids, false),
        () => settle(session, current, ids, true),
      );
  }, [
    session,
    readMemberKey,
    attempt,
    draftRoster,
    channel?.channelType,
    nameReads,
  ]);
  useEffect(() => {
    const members = memberKey ? memberKey.split(":") : [];
    // A one-to-one DM's other member gets every message there, and the Solo
    // toolbar's agents every message sent with them picked, so they can't be
    // named quietly; nor can you, or a team.
    const partner =
      channel?.channelType === "dm" && channel.members?.length === 2
        ? channel.members.find((key) => key !== session.viewer)
        : roster?.partner;
    const matching = !admitted
      ? []
      : quiet
        ? choices.filter(
            ({ recipient }) =>
              recipient.pubkey !== session.viewer &&
              recipient.pubkey !== partner &&
              !toolbar.includes(recipient.pubkey),
          )
        : choices;
    const matchingTeams = admitted && !quiet ? teams.choices : [];
    const membershipMissing =
      !draftRoster && (!inviteAgents || !!channel) && !channel?.members;
    const membershipError = !draftRoster && list.error;
    // A multi-word query that continues no known name is prose, not a search.
    if (
      !admitted &&
      !model.pending &&
      !model.directory.loading &&
      !model.directory.error
    ) {
      const withdraw = publish({ items: [] });
      return () => {
        if (withdraw) withdraw();
      };
    }
    // Each shown row asks; one pass instead of one scan per row.
    const memberKeys = new Set(members);
    const available = [
      ...matching.map(
        ({
          recipient,
          label,
          elsewhere,
          disabled,
          otherName,
          agent,
          execution,
        }) => {
          const detail = quiet
            ? [
                otherName,
                memberKeys.has(recipient.pubkey)
                  ? undefined
                  : channel?.channelType === "dm"
                    ? "not in this DM"
                    : "not in this channel",
                "won't be notified",
              ]
                .filter(Boolean)
                .join(" · ")
            : (disabled ??
              // The other verified name sits beside the detail.
              ([
                otherName,
                remoteMentionDetail(execution),
                model.managedBy.get(recipient.pubkey),
                memberKeys.has(recipient.pubkey)
                  ? undefined
                  : inviteAgents &&
                      !outsideMentionReferences(
                        channel,
                        agents.identities,
                        recipient.pubkey,
                      )
                    ? parentAdmission
                      ? "Adds to channel"
                      : "Adds to chat"
                    : outsideMentionDetail(
                        channel,
                        elsewhere,
                        agent && addsAgents,
                      ),
              ]
                .filter(Boolean)
                .join(" · ") ||
                undefined));
          return {
            // No one is added or notified, so nothing here can refuse them.
            ...(quiet ? {} : { disabled }),
            // Every key that ends a typed name selects only the exact name.
            canSelect: (key: string) =>
              (quiet || !mentionTerminator(key) || !teams.blocksSpace) &&
              model.canSelect(recipient.pubkey, mentionTerminator(key)),
            id: recipient.pubkey,
            label,
            agent,
            ...(detail ? { detail } : {}),
            preview: (
              <Avatar
                alt=""
                fallback={label}
                src={avatarMedia(
                  profiles.get(recipient.pubkey)?.picture ??
                    model.directory.people.find(
                      (person) => person.pubkey === recipient.pubkey,
                    )?.picture,
                  session.media,
                )}
                size="default"
                shape={agent ? "squircle" : "circle"}
              />
            ),
            // An agent tag stops a DM send whose profile check fails.
            edit: {
              mention: {
                ...recipient,
                ...(agent ? { agent: true as const } : {}),
                ...(quiet ? { quiet: true as const } : {}),
              },
            },
          };
        },
      ),
      ...matchingTeams.map((team) => ({
        id: team.id,
        label: team.name,
        detail: team.detail,
        disabled: team.disabled,
        canSelect: team.canSelect,
        preview: (
          <TeamMentionAvatars session={session} recipients={team.recipients} />
        ),
        // One chip for the team; a name no chip can hold stays one per agent.
        edit: team.disabled
          ? { text: `@${team.name}` }
          : chipLabel(team.name)
            ? { mentions: team.recipients, team: team.name }
            : { mentions: team.recipients },
      })),
    ];
    const key = JSON.stringify([
      channelId,
      inviteAgents,
      query.start,
      query.query,
    ]);
    const ids =
      shown.current?.session === session && shown.current.key === key
        ? shown.current.ids
        : [];
    const known = new Set(ids);
    // Teams ready at first publication take their ranked place among the
    // choices within the cap, so on a bare `@` they and your own agents lead.
    // Once shown, the budget is append-only, regardless of which source
    // arrives next; new rows keep that order among themselves.
    const ranked = withTeams(
      matching,
      matchingTeams,
      (team) => team.name,
      query.query,
    ).map((row) => ("team" in row ? row.team.id : row.choice.recipient.pubkey));
    const next = [...ids, ...ranked.filter((id) => !known.has(id))].slice(
      0,
      MENTION_ROWS,
    );
    shown.current = { session, key, ids: next };
    const byId = new Map(available.map((item) => [item.id, item]));
    // Space is undecided, not declined, only while evidence is still arriving:
    // members, names or agents loading, or the directory search waiting or
    // running. Then the host may hold the name and let the resolver apply
    // section 5 once the choice set is known. A known longer name that blocks
    // the query whatever else arrives declines Space: the next word may
    // complete that longer name, so Space stays prose and the query open. The
    // known set is every candidate the chooser has, not only the shown rows:
    // members or roster, offered agents and the directory rows received so
    // far, the same set `spaceId` is decided over. Anything else is prose.
    // With nothing listed, Enter and Tab have no row to wait on, so a name this
    // chooser leaves out decides nothing.
    const unlisted = !matching.length && !matchingTeams.length;
    const undecided =
      admitted &&
      (unlisted ||
        (model.spaceId === undefined && (quiet || !teams.blocksSpace))) &&
      (model.pending || model.outsidePending || model.directory.loading) &&
      pendingMentionQuery(query.query) &&
      !continuedMention(
        // A continuing name starts with the query: only indexed matches can
        // have one. A member still unknown or unnamed may have the exact
        // name, which no outside name blocks, so until every member is known
        // and named only members' names decline.
        matchingMentions(model.candidates, query.query).filter(
          (c) => !unlisted && (channelMember(c) || !model.missingNames),
        ),
        query.query,
      );
    const agentsFailed = agents.status === "error" || !!agents.error;
    const agentsRetrying =
      agentsFailed &&
      !!session.recovery &&
      !!agents.transient &&
      !recovery.shown;
    const agentsError = agentsFailed && !agentsRetrying;
    const withdraw = publish({
      spaceId: quiet
        ? matching.find(({ recipient }) => recipient.pubkey === model.spaceId)
            ?.recipient.pubkey
        : teams.blocksSpace
          ? undefined
          : model.spaceId,
      ...(undecided
        ? {
            spacePending: {
              name: query.query,
              ...(quiet ? { quiet: true as const } : {}),
              resolve: (signal: AbortSignal) =>
                resolveSpaceMention(
                  session,
                  {
                    channelId,
                    inviteAgents,
                    roster,
                    selected,
                    elsewhere: community?.joinable(),
                    teamNames: teams.readNames,
                    fixed,
                    ...(quiet ? { quiet } : {}),
                  },
                  query.query,
                  signal,
                ),
            },
          }
        : {}),
      items: next.flatMap((id) => byId.get(id) ?? []),
      ...(model.pending || model.outsidePending
        ? { status: "Loading recipients…" }
        : model.directory.error
          ? { status: model.directory.error }
          : !admitted
            ? {}
            : model.archives.status === "error"
              ? { status: "Archive information unavailable. Retry to refresh." }
              : agentsError
                ? { status: "Could not load agents. Retry to refresh." }
                : admitted && membershipMissing
                  ? { status: "Channel membership unavailable." }
                  : admitted && membershipError
                    ? { status: "Could not refresh channel membership." }
                    : // Only a failed read: a member who never set a name is
                      // a complete answer, not an error.
                      error
                      ? {
                          status:
                            "Could not load some names. Retry to refresh.",
                        }
                      : agentsRetrying
                        ? {
                            status:
                              "Reconnecting. Agents load when the connection is back.",
                          }
                        : model.directory.loading
                          ? { status: "Searching community…" }
                          : teams.status
                            ? { status: teams.status }
                            : {}),
      ...((admitted && teams.canRetry) ||
      model.directory.error ||
      (admitted &&
        (model.archives.status === "error" ||
          agentsFailed ||
          membershipMissing ||
          membershipError ||
          error))
        ? {
            retry: () => {
              void teams.retry();
              model.directory.retry();
              // Reread the agent library only when it failed: while a reload
              // runs, shown rows that depend on it are disabled.
              const library = session.agentLibrary.snapshot();
              void session.agentChoices.refresh(
                (model.includeLegacy && agentsFailed) ||
                  teams.includeLegacy ||
                  (agentsFailed &&
                    (library.status === "error" || !!library.error)),
              );
              void session.archives?.refresh();
              retry((value) => value + 1);
              if (membershipMissing || membershipError)
                session.channels.refreshList?.();
            },
          }
        : {}),
    });
    return () => {
      if (withdraw) withdraw();
    };
  }, [
    session,
    publish,
    admitted,
    query.query,
    query.start,
    channelId,
    memberKey,
    model,
    teams,
    profiles,
    list,
    agents,
    error,
    choices,
    channel,
    draftRoster,
    roster,
    inviteAgents,
    parentAdmission,
    addsAgents,
    selected,
    community,
    fixed,
    quiet,
    toolbar,
    recovery.shown,
  ]);
  return null;
}
