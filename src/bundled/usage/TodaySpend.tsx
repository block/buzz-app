import {
  type ComponentType,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { bundledPoster } from "../../features/agents/avatar-packs";
import type { Agent } from "../../features/agents/service";
import { relayOrigin } from "../../features/communities/destination";
import type { ComposerMenuRowProps } from "../../features/conversation/contracts";
import type { Navigation } from "../../features/navigation/controller";
import type { RelayData } from "../../features/relay/service";
import { avatarMedia, identityPicture } from "../../shared/avatar-source";
import { ChartBarIcon } from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Button } from "../../shared/design-system/ui/Button";
import {
  MenuItem,
  MenuNote,
  MenuSection,
  MenuTrailing,
} from "../../shared/design-system/ui/Menu";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import {
  PopoverPopup,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { agentTarget } from "../agents/routes";
import { cost } from "./format";
import type { Stats, Total } from "./stats";
import type { TodayStore } from "./today";
import styles from "./Usage.module.css";

/** Agents the card lists before it points to Usage for the rest. */
export const SHOWN_AGENTS = 5;

const emptySubscribe = () => () => {};

/** A cost as shown: `—` when unknown, `~` before it when some went uncounted. */
const shown = (total: Total) =>
  total.value === undefined
    ? "—"
    : `${total.partial ? "~" : ""}${cost(total.value)}`;
/** The same, spelled out for an accessible name. */
const spoken = (total: Total) =>
  total.value === undefined
    ? "unknown"
    : `${total.partial ? "about " : ""}${cost(total.value)}`;
const agentLabel = (name: string, total: Total) =>
  `${name}, ${spoken(total)}. Open in Agents`;
/** Where an agent's own things open: as its owner, in its community. */
const scopeOf = (agent: Agent) => ({
  viewer: agent.owner,
  communityOrigin: relayOrigin(agent.relay),
});

export type AgentRelayLookup = (agent: Agent) => RelayData | undefined;

/** Today's estimated spend of the viewer's agents on this computer, in the
 * composer, with each agent's share a click away. */
export function TodaySpend({
  store,
  open: navigate,
  openUsage,
  relayOf,
}: {
  store: TodayStore;
  open: Navigation["open"];
  openUsage: () => void;
  relayOf?: AgentRelayLookup | undefined;
}) {
  const today = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [open, setOpen] = useState(false);
  // A composer coming into view reads again once the last read is stale.
  // The store watches agents, turns, the window and midnight while shown.
  useEffect(() => {
    void store.refresh();
  }, [store]);
  // Nothing shows before the first read, or without an agent here to read.
  if (!today?.agents) return null;
  const { result } = today;
  const usage = () => {
    setOpen(false);
    openUsage();
  };
  const openAgent = (agent: Agent) => {
    setOpen(false);
    void navigate({
      ...agentTarget(agent.pubkey),
      scope: scopeOf(agent),
    });
  };
  return (
    <PopoverRoot
      open={open}
      onOpenChange={(next) => {
        if (next) void store.refresh();
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            aria-label={`Estimated agent spend today: ${spoken(result.cost)}`}
          >
            <span className={styles.label}>Today</span>
            <span className={styles.spendAmount}>{shown(result.cost)}</span>
          </Button>
        }
      />
      <PopoverPopup side="top" align="end" size="fit" padding="list">
        <div className={styles.spendHeader}>
          <PopoverTitle>Today</PopoverTitle>
          <span className={styles.spendTotal}>{shown(result.cost)}</span>
        </div>
        <SpendList
          result={result}
          relayOf={relayOf}
          onSelectAgent={openAgent}
        />
        <div className={styles.spendFooter}>
          <span className={styles.label}>Estimated at list prices</span>
          <Button variant="link" size="caption" onClick={usage}>
            Open Usage
          </Button>
        </div>
      </PopoverPopup>
    </PopoverRoot>
  );
}

/** The same spend as a row of the composer's tool menu, its breakdown
 * beside it. */
export function TodaySpendRow({
  store,
  open: navigate,
  openUsage,
  relayOf,
  Row,
}: {
  store: TodayStore;
  open: Navigation["open"];
  openUsage: () => void;
  relayOf?: AgentRelayLookup | undefined;
  Row: ComponentType<ComposerMenuRowProps>;
}) {
  const today = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    void store.refresh();
  }, [store]);
  if (!today?.agents) return null;
  const { result } = today;
  const openAgent = (agent: Agent) => {
    void navigate({
      ...agentTarget(agent.pubkey),
      scope: scopeOf(agent),
    });
  };
  return (
    <Row
      label="Today"
      icon={<ChartBarIcon size={16} aria-hidden="true" />}
      detail={shown(result.cost)}
      submenu={
        <>
          <MenuSection>
            <SpendList
              result={result}
              relayOf={relayOf}
              onSelectAgent={openAgent}
              menu
            />
            <MenuNote>Estimated at list prices</MenuNote>
          </MenuSection>
          <MenuSection>
            <Row label="Open Usage" onSelect={openUsage} />
          </MenuSection>
        </>
      }
    />
  );
}

/** Resolves an agent's avatar through its own community session so protected
 * relay media loads across communities, falling back to its initial squircle. */
function AgentAvatar({
  agent,
  relayOf,
}: {
  agent: Agent;
  relayOf?: AgentRelayLookup | undefined;
}) {
  const relay = relayOf?.(agent);
  const session = useSyncExternalStore(
    relay?.subscribe ?? emptySubscribe,
    () => relay?.snapshot().session,
    () => relay?.snapshot().session,
  );
  const profiles = session?.profiles;
  const profile = useSyncExternalStore(
    profiles?.subscribe ?? emptySubscribe,
    () => profiles?.snapshot().get(agent.pubkey),
    () => profiles?.snapshot().get(agent.pubkey),
  );
  const picture = identityPicture(profile, agent.picture);
  const src =
    (picture && bundledPoster(picture)) ?? avatarMedia(picture, session?.media);
  return (
    <Avatar
      src={src}
      alt=""
      fallback={agent.name}
      size="small"
      shape="squircle"
    />
  );
}

/** Each agent's share, the first few by spend. */
function SpendList({
  result,
  relayOf,
  onSelectAgent,
  menu,
}: {
  result: Stats;
  relayOf?: AgentRelayLookup | undefined;
  onSelectAgent: (agent: Agent) => void;
  menu?: boolean;
}) {
  const listed = result.agents.slice(0, SHOWN_AGENTS);
  const more = result.agents.length - listed.length;
  if (!listed.length) return null;
  if (menu) {
    return (
      <>
        {listed.map((entry) => (
          <MenuItem
            key={`${entry.agent.key}:${entry.harness}`}
            label={entry.agent.name}
            aria-label={agentLabel(entry.agent.name, entry.cost)}
            onClick={() => onSelectAgent(entry.agent)}
          >
            <AgentAvatar agent={entry.agent} relayOf={relayOf} />
            <span className={styles.spendName}>{entry.agent.name}</span>
            <MenuTrailing>
              <span
                className={`${styles.spendAmount} ${styles.spendMenuAmount}`}
              >
                {shown(entry.cost)}
              </span>
            </MenuTrailing>
          </MenuItem>
        ))}
        {more > 0 && <MenuNote>{more} more</MenuNote>}
      </>
    );
  }
  return (
    <ul className={styles.spendList} aria-label="By agent">
      {listed.map((entry) => (
        <li
          key={`${entry.agent.key}:${entry.harness}`}
          className={styles.spendItem}
        >
          <NavigationItem
            icon={<AgentAvatar agent={entry.agent} relayOf={relayOf} />}
            label={entry.agent.name}
            trailing={
              <span className={styles.spendAmount}>{shown(entry.cost)}</span>
            }
            aria-label={agentLabel(entry.agent.name, entry.cost)}
            onClick={() => onSelectAgent(entry.agent)}
          />
        </li>
      ))}
      {more > 0 && <li className={styles.spendMore}>{more} more</li>}
    </ul>
  );
}
