import {
  type ComponentType,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ComposerMenuRowProps } from "../../features/conversation/contracts";
import { ChartBarIcon } from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Button } from "../../shared/design-system/ui/Button";
import { MenuNote, MenuSection } from "../../shared/design-system/ui/Menu";
import {
  PopoverPopup,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { cost } from "./format";
import { conversationCost, dayStart, type Stats, type Total } from "./stats";
import type { Today, TodayStore } from "./today";
import styles from "./Usage.module.css";

/** Agents the card lists before it points to Usage for the rest. */
export const SHOWN_AGENTS = 5;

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

/** The composer's conversation: its share of today shows first. */
type Conversation = {
  channelId?: string | undefined;
  threadRootId?: string | undefined;
};
type Here = Readonly<{ where: string; total: Total }>;
/** What agents spent today in the composer's conversation; undefined where
 * they spent nothing, so today's total shows alone. */
function spentHere(
  today: Today,
  { channelId, threadRootId }: Conversation,
): Here | undefined {
  if (!channelId) return undefined;
  const spent = conversationCost(
    today.usage,
    channelId,
    threadRootId,
    dayStart(today.now),
  );
  if (!spent.value) return undefined;
  return {
    where: threadRootId ? "This thread" : "This channel",
    // A read that failed, or a cost left unknown, makes today's total
    // partial; the conversation's share is then uncertain too.
    total: { ...spent, partial: spent.partial || today.result.cost.partial },
  };
}

/** Today's estimated spend of the viewer's agents on this computer, in the
 * composer, with each agent's share a click away. */
export function TodaySpend({
  store,
  openUsage,
  ...conversation
}: {
  store: TodayStore;
  openUsage: () => void;
} & Conversation) {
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
  const here = spentHere(today, conversation);
  const usage = () => {
    setOpen(false);
    openUsage();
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
            aria-label={
              here
                ? `Estimated agent spend today: ${here.where.toLowerCase()} ${spoken(here.total)}, all ${spoken(result.cost)}`
                : `Estimated agent spend today: ${spoken(result.cost)}`
            }
          >
            {here ? (
              <span className={styles.spendStack}>
                <span className={styles.spendHere}>{shown(here.total)}</span>
                <span className={styles.spendAll}>
                  Today {shown(result.cost)}
                </span>
              </span>
            ) : (
              <>
                <span className={styles.label}>Today</span>
                <span className={styles.spendAmount}>{shown(result.cost)}</span>
              </>
            )}
          </Button>
        }
      />
      <PopoverPopup side="top" align="end" size="fit" padding="list">
        <div className={styles.spendHeader}>
          <PopoverTitle>Today</PopoverTitle>
          <span className={styles.spendTotal}>{shown(result.cost)}</span>
        </div>
        {here && <HereRow here={here} />}
        <SpendList result={result} />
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
  openUsage,
  Row,
  ...conversation
}: {
  store: TodayStore;
  openUsage: () => void;
  Row: ComponentType<ComposerMenuRowProps>;
} & Conversation) {
  const today = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    void store.refresh();
  }, [store]);
  if (!today?.agents) return null;
  const { result } = today;
  const here = spentHere(today, conversation);
  return (
    <Row
      label="Today"
      icon={<ChartBarIcon size={16} aria-hidden="true" />}
      detail={shown(result.cost)}
      submenu={
        <>
          <MenuSection>
            {here && (
              <div className={styles.spendMenuList}>
                <HereRow here={here} />
              </div>
            )}
            <SpendList result={result} menu />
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

/** The composer's conversation's share, above the agents'. */
const HereRow = ({ here }: { here: Here }) => (
  <div className={styles.spendRow}>
    <span />
    <span className={styles.name}>{here.where}</span>
    <span className={styles.spendAmount}>{shown(here.total)}</span>
  </div>
);

/** Each agent's share, the first few by spend. */
function SpendList({ result, menu }: { result: Stats; menu?: boolean }) {
  const listed = result.agents.slice(0, SHOWN_AGENTS);
  const more = result.agents.length - listed.length;
  return (
    listed.length > 0 && (
      <ul
        className={`${styles.spendList}${menu ? ` ${styles.spendMenuList}` : ""}`}
        aria-label="By agent"
      >
        {listed.map((entry) => (
          <li
            key={`${entry.agent.key}:${entry.harness}`}
            className={styles.spendRow}
            aria-label={`${entry.agent.name}, ${spoken(entry.cost)}`}
          >
            <Avatar
              src={entry.agent.picture}
              alt=""
              fallback={entry.agent.name}
              size="small"
              shape="squircle"
            />
            <span className={styles.name}>{entry.agent.name}</span>
            <span className={styles.spendAmount}>{shown(entry.cost)}</span>
          </li>
        ))}
        {more > 0 && (
          <li className={`${styles.spendRow} ${styles.spendMore}`}>
            {more} more
          </li>
        )}
      </ul>
    )
  );
}
