import { selectProfiles } from "../../features/relay/profile-selection";
import type { Profile } from "../../features/relay/contracts";

const noAudienceSubscribe = () => () => {};
const emptyProfilesMap: ReadonlyMap<string, Profile> = new Map();
const emptyAudienceProfiles = () => emptyProfilesMap;
import { useProfileGeneration } from "../../features/relay/react";
import { TeamMentionAvatars } from "./TeamMentionAvatars";
import {
  PopoverRoot,
  PopoverTrigger,
  PopoverPopup,
} from "../../shared/design-system/ui/Popover";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { SearchField } from "../../shared/design-system/ui/SearchField";
import { Button } from "../../shared/design-system/ui/Button";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import {
  AvatarStack,
  AvatarStackCount,
} from "../../shared/design-system/ui/AvatarStack";
import {
  AtIcon,
  CaretDownIcon,
  CheckIcon,
  CircleNotchIcon,
  RobotIcon,
  WarningCircleIcon,
} from "../../shared/design-system/icons/index";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useTeamMentions } from "./use-team-mentions";
import { useMentionChoices } from "./use-mention-choices";
import {
  fullSession,
  type ComposerSession,
} from "../../features/messages/composer-session";
import { rosterRecovering } from "../../features/relay/live-recovery";
import { useRecovery } from "../../features/relay/RecoveryNotice";
import { LoadStatusIndicator } from "../../shared/LoadStatusIndicator";
import { withHumanMentionSelection } from "../../features/messages/mention-draft";
import { withTeams } from "./mention-ranking";
import {
  outsideMentionDetail,
  remoteMentionDetail,
} from "./mention-candidates";
import {
  allowsOutsideMentions,
  directMessageAddsAgents,
  FixedDirectMessage,
  outsideMentionReferences,
} from "../../features/messages/mention-admission";
import { matchPerson } from "../../features/search/person-match";
import { MatchedLabel } from "../../features/search/MatchedLabel";
import { useSearchHighlight } from "../../features/search/use-search-highlight";
import { useCheckedAtOpen } from "../../features/search/checked-first";
import "../../shared/design-system/styles/scrollbars.css";
import styles from "./Mentions.module.css";

import type { ComposerToolProps } from "../../features/conversation/contracts";
import type { InsertTeam } from "../../features/conversation/insert-team";
import { avatarMedia } from "../../shared/avatar-source";

const noHoverQuery = "(hover: none)";
function subscribeNoHover(listener: () => void) {
  const media =
    typeof window !== "undefined" ? window.matchMedia?.(noHoverQuery) : null;
  media?.addEventListener("change", listener);
  return () => media?.removeEventListener("change", listener);
}
const readNoHover = () =>
  typeof window !== "undefined" && !!window.matchMedia?.(noHoverQuery).matches;

type PickerLoadIssue = {
  state: "error" | "reconnecting";
  label: string;
  reason: string;
  retry(): void;
};

/** Inline recovery/error indicator on the search line; returns focus to the
 * search field if recovery clears while its Retry control holds focus. On
 * touch devices without hover, the icon stays inline and opens a compact
 * popover with the reason and Retry action on demand. */
function PickerLoadStatus({
  issue,
  focusAfter,
}: {
  issue: PickerLoadIssue;
  focusAfter: RefObject<HTMLElement | null>;
}) {
  const noHover = useSyncExternalStore(
    subscribeNoHover,
    readNoHover,
    () => false,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const popoverContent = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () => () => {
      const active = document.activeElement;
      if (active === button.current || popoverContent.current?.contains(active))
        focusAfter.current?.focus();
    },
    [focusAfter],
  );
  if (!noHover)
    return (
      <LoadStatusIndicator
        state={issue.state}
        label={issue.label}
        reason={issue.reason}
        buttonRef={button}
        onRetry={issue.retry}
      />
    );
  const icon =
    issue.state === "error" ? (
      <WarningCircleIcon aria-hidden="true" />
    ) : (
      <CircleNotchIcon
        aria-hidden="true"
        className="motion-safe:animate-spin"
      />
    );
  return (
    <span
      className={styles.loadStatus}
      role={issue.state === "error" ? "alert" : "status"}
    >
      <span className="sr-only">{issue.reason}</span>
      <PopoverRoot open={detailsOpen} onOpenChange={setDetailsOpen}>
        <PopoverTrigger
          render={
            <IconButton
              ref={button}
              size="xs"
              variant={issue.state === "error" ? "destructive" : "ghost"}
              aria-label={issue.label}
              title={issue.reason}
              icon={icon}
            />
          }
        />
        <PopoverPopup
          side="bottom"
          align="end"
          sideOffset={4}
          size="compact"
          aria-label={issue.label}
        >
          <div ref={popoverContent} className={styles.loadStatusPopover}>
            <p className="text-caption text-subtle">{issue.reason}</p>
            <Button
              variant="subtle"
              size="sm"
              type="button"
              onClick={() => {
                setDetailsOpen(false);
                issue.retry();
              }}
            >
              Retry
            </Button>
          </div>
        </PopoverPopup>
      </PopoverRoot>
    </span>
  );
}

/** Select identities from the shared relay roster, never from display-name matching. */
export function MentionPicker({
  session,
  channelId,
  disabled,
  inviteAgents,
  audience,
  select,
  selectTeam,
  focusDraft,
  compact,
}: {
  session: ComposerSession;
  scope: string;
  channelId: string;
  disabled: boolean;
  inviteAgents?: boolean | undefined;
  audience?: ComposerToolProps["audience"];
  select: ComposerToolProps["insertMention"];
  selectTeam?: InsertTeam | undefined;
  /** Return typing to the draft when the agent menu closes. */
  focusDraft?: ComposerToolProps["focus"];
  /** The toolbar is folded: one agent's pill drops its name. */
  compact?: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string>();
  const [namesAttempt, setNamesAttempt] = useState(0);
  const handledNamesAttempt = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const controls = useRef<HTMLFieldSetElement>(null);
  const accepted = useRef(false);
  // How the agent menu last closed: undefined while open.
  const closedBy = useRef<"outside" | "inside">(undefined);
  const searchInput = useRef<HTMLElement>(null);
  // The picker stays mounted while closed; each opening is its own lifetime.
  const [opening, setOpening] = useState(0);
  const lifetime = `picker:${useId()}:${opening}`;
  // Agents addressed at opening, or when the search last changed, list first.
  const addressedAtOpen = useCheckedAtOpen(
    audience?.recipients ?? [],
    `${opening}:${search.trim()}`,
  );
  const addressed = useMemo(
    () => new Set(addressedAtOpen.map((person) => person.pubkey)),
    [addressedAtOpen],
  );
  const model = useMentionChoices(
    session,
    channelId,
    inviteAgents,
    search,
    lifetime,
    open && !disabled,
    addressed,
    !audience,
  );
  const {
    profiles,
    agents,
    list,
    channel,
    roster: draftRoster,
    choices: candidates,
  } = model;
  const teams = useTeamMentions(
    session,
    channelId,
    inviteAgents,
    search,
    model,
    open && !disabled && !!selectTeam,
  );
  // The closed agent menu only renders an avatar for a single recipient; when
  // several are addressed, the composer's avatar strip follows them instead.
  const triggerRecipient =
    audience?.recipients.length === 1
      ? (audience.recipients[0]?.pubkey ?? "")
      : "";
  const audienceSelection = useMemo(
    () =>
      triggerRecipient
        ? selectProfiles(session.profiles, [triggerRecipient])
        : undefined,
    [session.profiles, triggerRecipient],
  );
  const audienceProfiles = useSyncExternalStore(
    audienceSelection?.subscribe ?? noAudienceSubscribe,
    audienceSelection?.snapshot ?? emptyAudienceProfiles,
    audienceSelection?.snapshot ?? emptyAudienceProfiles,
  );
  const parentAdmission = !!channel && channel.channelType !== "solo";
  // A DM adds the agents tagged in it; its people stay references.
  const addsAgents = directMessageAddsAgents(
    session,
    channel,
    useContext(FixedDirectMessage),
  );
  const members =
    draftRoster?.map((person) => person.pubkey) ?? channel?.members;
  // Only an open chooser demands names; typing must not join every member.
  const memberKey = open && !draftRoster ? (members?.join(":") ?? "") : "";
  const profileGeneration = useProfileGeneration(session.profiles);
  useEffect(() => {
    void profileGeneration;
    if (draftRoster || !open || !memberKey) {
      setError(undefined);
      return;
    }
    let current = true;
    const manual = namesAttempt !== handledNamesAttempt.current;
    handledNamesAttempt.current = namesAttempt;
    setError(undefined);
    void session.profiles
      .ensure(memberKey.split(":"), manual ? "foreground" : "background")
      .catch(() => {
        if (current)
          setError(
            "Names unavailable. Exact public keys still identify recipients.",
          );
      });
    return () => {
      current = false;
    };
  }, [session, open, memberKey, draftRoster, profileGeneration, namesAttempt]);
  // Count only open choosers as recovery demand so session recovery retries
  // the agent list while this picker uses it and stops once it closes.
  const retainAgentRecovery =
    open &&
    !disabled &&
    (model.includeLegacy || teams.includeLegacy || !!agents.transient);
  useEffect(() => {
    if (retainAgentRecovery)
      return session.agentChoices.retain({ recovery: true });
  }, [session, retainAgentRecovery]);
  const full = fullSession(session);
  const recovery = useRecovery(session.recovery);
  const rosterRetrying = useSyncExternalStore(
    full?.live && open && !draftRoster && list.error
      ? full.live.subscribe
      : noAudienceSubscribe,
    () =>
      !!full?.live &&
      !!full.recovery &&
      rosterRecovering(full.live.snapshot().roster),
    () => false,
  );
  const chooseRecipient = (
    recipient: (typeof candidates)[number]["recipient"],
  ) => {
    if (!model.canSelect(recipient.pubkey)) return;
    // Alone with agents: a pick adds or removes that agent, never the last,
    // and the menu stays open for more.
    if (audience) {
      audience.toggle(recipient);
      return;
    }
    // An agent tag stops a DM send whose profile check fails.
    const agent = candidates.some(
      (choice) => choice.recipient.pubkey === recipient.pubkey && choice.agent,
    );
    if (select(agent ? { ...recipient, agent: true } : recipient)) {
      accepted.current = true;
      setOpen(false);
    }
  };
  const chooseTeam = (team: (typeof teams.choices)[number]) => {
    if (audience) {
      if (!team.canSelect() || !team.recipients.length) return;
      audience.only(team.recipients);
      accepted.current = true;
      setOpen(false);
      return;
    }
    if (team.canSelect() && selectTeam?.(team.recipients, team.name)) {
      accepted.current = true;
      setOpen(false);
    }
  };
  const personKey = (pubkey: string) => `person:${pubkey}`;
  const teamKey = (id: string) => `team:${id}`;
  type Row =
    | { choice: (typeof candidates)[number] }
    | { team: (typeof teams.choices)[number] };
  const rowKey = (row: Row) =>
    "team" in row
      ? teamKey(row.team.id)
      : personKey(row.choice.recipient.pubkey);
  // Agents addressed at opening stay first while browsing the agent menu;
  // saved teams take their ranked place among the rest.
  let lead = 0;
  if (audience && !search.trim())
    while (
      lead < candidates.length &&
      addressed.has(candidates[lead]?.recipient.pubkey ?? "")
    )
      lead += 1;
  const ranked: Row[] = [
    ...candidates.slice(0, lead).map((choice) => ({ choice })),
    ...withTeams(
      candidates.slice(lead),
      teams.choices,
      (team) => team.name,
      search,
    ),
  ];
  // Shown rows never move for one search (README section 6): later rows,
  // such as teams that load after the choices, are added below them.
  // A search with no rows drops the kept order, so returning to an earlier
  // search ranks it afresh instead of restoring that search's old rows.
  const orderKey = JSON.stringify([lifetime, search]);
  const [order, setOrder] = useState<{
    session: ComposerSession;
    key: string;
    ids: readonly string[];
  }>();
  const kept =
    order?.session === session && order.key === orderKey ? order.ids : [];
  const keptIds = new Set(kept);
  const ids = [...kept, ...ranked.map(rowKey).filter((id) => !keptIds.has(id))];
  if (!ids.length) {
    if (order) setOrder(undefined);
  } else if (ids.length !== kept.length)
    setOrder({ session, key: orderKey, ids });
  const byRow = new Map(ranked.map((row) => [rowKey(row), row]));
  const rows = ids.flatMap((id) => byRow.get(id) ?? []);
  // Highlight follows the shown order, including addressed-first rows.
  // The highlight skips rows that cannot be chosen, as the arrow keys did.
  const highlight = useSearchHighlight({
    query: search,
    keys: disabled
      ? []
      : rows
          .filter((row) =>
            "team" in row ? !row.team.disabled : !row.choice.disabled,
          )
          .map(rowKey),
    onChoose: (key) => {
      const person = candidates.find(
        (choice) => personKey(choice.recipient.pubkey) === key,
      );
      if (person) return chooseRecipient(person.recipient);
      const team = teams.choices.find((choice) => teamKey(choice.id) === key);
      if (team) chooseTeam(team);
    },
    open: open && !disabled,
    // Enter chose the first row before anything was typed; keep that, and
    // show which row it is. The agent menu marks who is addressed instead,
    // so nothing looks hovered until the pointer or keyboard says so.
    highlightEmpty: !audience,
    wrap: true,
  });
  const highlightedLabel =
    candidates.find(
      (choice) => personKey(choice.recipient.pubkey) === highlight.active,
    )?.label ??
    teams.choices.find((team) => teamKey(team.id) === highlight.active)?.name;
  // Underline with the same rule that ranks mentions.
  const matched = (label: string) =>
    search.trim() ? matchPerson(label, search)?.positions : undefined;
  // Agent rows may still arrive: the agent list is loading, or the chooser
  // waits on a read of it (inviting, or the hold of README section 6) that
  // the combined status misses once native inventory is ready. Members and a
  // roster have their own status text.
  const agentsLoading = agents.status === "loading" || model.agentsPending;
  const agentsFailed = agents.status === "error" || !!agents.error;
  const agentsRetrying = !!session.recovery && !!agents.transient;
  const agentsWarning = agentsFailed && (!agentsRetrying || recovery.shown);
  const retryAgents = () =>
    void session.agentChoices.refresh(
      model.includeLegacy ||
        teams.includeLegacy ||
        session.agentLibrary.snapshot().status === "error" ||
        !!session.agentLibrary.snapshot().error,
      { fresh: true },
    );
  const pickerIssues: PickerLoadIssue[] = [];
  if (agentsWarning)
    pickerIssues.push({
      state: "error",
      label: "Retry agent list",
      reason: agents.error ?? "Could not load agents.",
      retry: retryAgents,
    });
  else if (agentsRetrying)
    pickerIssues.push({
      state: "reconnecting",
      label: "Retry agent list",
      reason: "Reconnecting. Agents load when the connection is back.",
      retry: retryAgents,
    });
  if (teams.failed)
    pickerIssues.push({
      state: "error",
      label: "Retry legacy teams",
      reason: teams.error ?? "Could not load legacy teams.",
      retry: teams.retry,
    });
  else if (teams.retrying)
    pickerIssues.push({
      state: "reconnecting",
      label: "Retry legacy teams",
      reason: "Reconnecting. Legacy teams load when the connection is back.",
      retry: teams.retry,
    });
  const archivesError = model.archives.status === "error";
  const archivesRetrying =
    !!session.recovery && archivesError && !!model.archives.transient;
  if (archivesError && (!archivesRetrying || recovery.shown))
    pickerIssues.push({
      state: "error",
      label: "Retry archive information",
      reason: model.archives.error ?? "Archive information unavailable.",
      retry: () => void session.archives?.refresh(),
    });
  else if (archivesRetrying)
    pickerIssues.push({
      state: "reconnecting",
      label: "Retry archive information",
      reason:
        "Reconnecting. Archive information loads when the connection is back.",
      retry: () => void session.archives?.refresh(),
    });
  if (!draftRoster && list.error) {
    if (rosterRetrying && !recovery.shown)
      pickerIssues.push({
        state: "reconnecting",
        label: "Retry channel membership",
        reason:
          "Reconnecting. Channel membership refreshes when the connection is back.",
        retry: () => session.channels.refreshList?.(),
      });
    else
      pickerIssues.push({
        state: "error",
        label: "Retry channel membership",
        reason: "Could not refresh channel membership.",
        retry: () => session.channels.refreshList?.(),
      });
  }
  if (model.directory.error)
    pickerIssues.push({
      state: "error",
      label: "Retry community search",
      reason: model.directory.error,
      retry: model.directory.retry,
    });
  if (error)
    pickerIssues.push({
      state: "error",
      label: "Retry member names",
      reason: error,
      retry: () => setNamesAttempt((value) => value + 1),
    });
  const errorIssues = pickerIssues.filter((issue) => issue.state === "error");
  const visibleIssues = errorIssues.length ? errorIssues : pickerIssues;
  const loadIssue: PickerLoadIssue | undefined = visibleIssues.length
    ? {
        state: errorIssues.length ? "error" : "reconnecting",
        label:
          visibleIssues.length === 1
            ? (visibleIssues[0]?.label ?? "Retry")
            : errorIssues.length
              ? "Retry failed reads"
              : "Retry loading",
        reason: visibleIssues.map((issue) => issue.reason).join(" "),
        retry: () => {
          for (const issue of pickerIssues) issue.retry();
        },
      }
    : undefined;
  // No results is only known once nothing is pending and the agent read has
  // not failed: Retry may still bring rows.
  const empty =
    !!members &&
    !model.pending &&
    !agentsLoading &&
    !agentsFailed &&
    !agentsRetrying &&
    !candidates.length &&
    !teams.choices.length;
  const teamRow = (team: (typeof teams.choices)[number]) => (
    <NavigationItem
      key={team.id}
      variant="option"
      data-mention-choice=""
      type="button"
      {...highlight.rowProps(teamKey(team.id))}
      selected={highlight.active === teamKey(team.id)}
      aria-current={false}
      disabled={disabled || !!team.disabled}
      label={<MatchedLabel label={team.name} positions={matched(team.name)} />}
      icon={
        <TeamMentionAvatars session={session} recipients={team.recipients} />
      }
      trailing={<span className="text-caption text-subtle">{team.detail}</span>}
      aria-label={`${team.name} · ${team.detail}`}
      onClick={(event) =>
        withHumanMentionSelection(event.nativeEvent, () => chooseTeam(team))
      }
    />
  );
  return (
    <PopoverRoot
      open={open && !disabled}
      onOpenChange={(next, details) => {
        setOpen(next);
        // Focus that left by a click or Tab keeps its new destination.
        closedBy.current = next
          ? undefined
          : details.reason === "outside-press" || details.reason === "focus-out"
            ? "outside"
            : "inside";
        if (next) {
          setOpening((value) => value + 1);
          accepted.current = false;
          if (!draftRoster) session.channels.ensureList();
        }
      }}
    >
      <fieldset
        ref={controls}
        disabled={disabled}
        className={styles.pickerControls}
        aria-label="Mention controls"
      >
        <PopoverTrigger
          disabled={disabled}
          render={
            audience && audience.recipients.length > 1 && audience.overflow ? (
              // More than the composer's faces show: the rest are counted
              // here, and this menu lists everyone.
              <Button
                variant="subtle"
                size="sm"
                disabled={disabled}
                ref={trigger}
                type="button"
                title="Change agents"
                aria-label={`Sending to ${audience.recipients
                  .map((person) => person.name)
                  .join(", ")}. Change agents`}
              >
                <AvatarStackCount count={audience.overflow} size="small" />
                <CaretDownIcon size={12} aria-hidden="true" />
              </Button>
            ) : audience && audience.recipients.length > 1 ? (
              // Several agents: the composer shows them as removable
              // avatars, and this opens the menu.
              <IconButton
                disabled={disabled}
                size="toolbar"
                ref={trigger}
                type="button"
                aria-label={`Sending to ${audience.recipients
                  .map((person) => person.name)
                  .join(", ")}. Change agents`}
                title="Change agents"
                icon={<CaretDownIcon size={16} aria-hidden="true" />}
              />
            ) : audience ? (
              <Button
                variant="subtle"
                size="sm"
                disabled={disabled}
                ref={trigger}
                type="button"
                style={{ maxWidth: "100%" }}
                // Folded, the name moves to the tooltip.
                title={compact ? audience.recipients[0]?.name : undefined}
                aria-label={
                  audience.recipients.length
                    ? `Sending to ${audience.recipients
                        .map((person) => person.name)
                        .join(", ")}. Change agents`
                    : "Choose agent"
                }
              >
                <AvatarStack
                  size="small"
                  items={audience.recipients.map((person) => ({
                    id: person.pubkey,
                    name: person.name,
                    src: avatarMedia(
                      audienceProfiles.get(person.pubkey)?.picture,
                      session.media,
                    ),
                    shape: "squircle",
                  }))}
                />
                {!(compact && audience.recipients.length) && (
                  <span className={styles.audienceName}>
                    {audience.recipients[0]?.name ?? "Choose agent"}
                  </span>
                )}
                <CaretDownIcon size={12} aria-hidden="true" />
              </Button>
            ) : (
              <IconButton
                hint="familiar"
                disabled={disabled}
                size="toolbar"
                ref={trigger}
                type="button"
                aria-label="Mention a member"
                title="Mention a member"
                icon={<AtIcon size={20} aria-hidden="true" />}
              />
            )
          }
        />
        <PopoverPopup
          side="top"
          sideOffset={4}
          anchor={() => controls.current?.closest("form") ?? trigger.current}
          padding="none"
          initialFocus={searchInput}
          style={{
            width: 380,
            height: "min(360px, var(--available-height))",
            overflow: "hidden",
            display: "flex",
          }}
          aria-label="Mention a member or agent"
          finalFocus={
            // The agent menu stays open across picks; closing it resumes
            // typing in the draft, unless focus went somewhere else. The
            // popup also asks while open, when the trigger changes shape.
            audience && focusDraft
              ? () => {
                  if (closedBy.current === "inside") focusDraft();
                  return false;
                }
              : !accepted.current
          }
        >
          <div className={styles.mentionContent}>
            <div className={styles.searchRow}>
              <SearchField
                variant="capsule"
                inputRef={searchInput}
                label={
                  !audience &&
                  allowsOutsideMentions(channel, draftRoster, inviteAgents)
                    ? "Search community people and agents"
                    : draftRoster
                      ? "Search recipients"
                      : "Search members and agents"
                }
                value={search}
                onValueChange={setSearch}
                disabled={disabled}
                aria-controls={highlight.listId}
                {...highlight.fieldProps}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                  // Shift+Enter and Shift+arrows stay text keys, as before.
                  const handled =
                    !event.shiftKey &&
                    withHumanMentionSelection(event.nativeEvent, () =>
                      highlight.keyDown(event),
                    );
                  // Keep these keys from the composer behind the popup.
                  if (handled || event.key === "Enter") event.stopPropagation();
                }}
              />
              {loadIssue && (
                <PickerLoadStatus issue={loadIssue} focusAfter={searchInput} />
              )}
            </div>
            {!draftRoster && inviteAgents && (
              <p>
                {parentAdmission
                  ? "Agents you mention join this channel when you send, with access to its history."
                  : "Agents you mention join this chat when you send, with access to its history."}
              </p>
            )}
            {model.directory.loading && (
              <p role="status">Searching community…</p>
            )}
            {agentsLoading &&
              !agentsFailed &&
              !agentsRetrying &&
              !candidates.length && <p role="status">Loading agents…</p>}
            {teams.status && !teams.failed && (
              <p role="status">{teams.status}</p>
            )}
            {!draftRoster && (!inviteAgents || !!channel) && !members && (
              <p role="status">Channel membership unavailable.</p>
            )}
            <div
              className={`${styles.mentionChoices} buzz-thin-scrollbar`}
              id={highlight.listId}
              {...highlight.listProps}
            >
              {rows.map((row) => {
                if ("team" in row) return teamRow(row.team);
                const {
                  recipient,
                  label,
                  agent,
                  elsewhere,
                  disabled: reason,
                  otherName,
                  execution,
                } = row.choice;
                const managedBy = model.managedBy.get(recipient.pubkey);
                const remoteDetail = remoteMentionDetail(execution);
                // Each addressed agent's row shows a check; fill is only
                // the keyboard and pointer highlight.
                const addressed = !!audience?.recipients.some(
                  (person) => person.pubkey === recipient.pubkey,
                );
                const focused =
                  highlight.active === personKey(recipient.pubkey);
                return (
                  <NavigationItem
                    variant="option"
                    // The exact key the row picks; its label may not show it.
                    data-mention-choice={recipient.pubkey}
                    type="button"
                    key={recipient.pubkey}
                    {...highlight.rowProps(personKey(recipient.pubkey))}
                    selected={audience ? false : focused}
                    highlighted={audience ? focused : false}
                    aria-current={false}
                    aria-pressed={audience ? addressed : undefined}
                    disabled={disabled || !!reason}
                    onClick={(event) =>
                      withHumanMentionSelection(event.nativeEvent, () =>
                        chooseRecipient(recipient),
                      )
                    }
                    label={
                      <span className="flex flex-col whitespace-normal">
                        {/* One element, so the flex column keeps the
                          underlined name on one line. */}
                        <span>
                          <MatchedLabel
                            label={label}
                            positions={matched(label)}
                          />
                          {agent && (
                            <span
                              aria-hidden="true"
                              className={styles.agentMark}
                            >
                              <RobotIcon />
                            </span>
                          )}
                          {agent && <span className="sr-only"> Agent</span>}
                        </span>
                        {reason && <small>{reason}</small>}
                        {(remoteDetail ||
                          otherName ||
                          managedBy ||
                          !members?.includes(recipient.pubkey)) && (
                          <small className="text-caption text-subtle">
                            {/* The other verified name sits beside the detail. */}
                            {[
                              otherName,
                              remoteDetail,
                              managedBy,
                              members?.includes(recipient.pubkey)
                                ? undefined
                                : inviteAgents &&
                                    !outsideMentionReferences(
                                      channel,
                                      agents.identities,
                                      recipient.pubkey,
                                    )
                                  ? parentAdmission
                                    ? "Adds to channel when you send"
                                    : "Adds to chat when you send"
                                  : outsideMentionDetail(
                                      channel,
                                      elsewhere,
                                      agent && addsAgents,
                                    ),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        )}
                      </span>
                    }
                    trailing={
                      addressed && <CheckIcon size={16} aria-hidden="true" />
                    }
                    icon={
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
                        size="large"
                        shape={agent ? "squircle" : "circle"}
                      />
                    }
                  />
                );
              })}
              {empty && <p>No matching channel members.</p>}
              {audience?.named && (
                <p className="text-caption text-subtle">
                  Your message tags{" "}
                  {audience.recipients.map((person) => person.name).join(", ")},
                  so picks here add or remove tags.
                </p>
              )}
              <p role="status" className="sr-only">
                {highlightedLabel
                  ? `${highlightedLabel}. Press Enter to ${audience ? "add or remove this agent" : "mention"}.`
                  : ""}
              </p>
            </div>
          </div>
        </PopoverPopup>
      </fieldset>
    </PopoverRoot>
  );
}
