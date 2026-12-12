import { useEffect, useState, useSyncExternalStore } from "react";
import type { Agents } from "../../features/agents/service";
import { useChannelList } from "../../features/relay/react";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { Select } from "../../shared/design-system/ui/Select";
import { Switch } from "../../shared/design-system/ui/Switch";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import {
  activeWatch,
  disableAutoFix,
  enableAutoFix,
  isAutoFix,
} from "./auto-fix";
import type { PullChecklist } from "./pull";
import { pullOf } from "./watch";
import { slug } from "./watcher";
import styles from "./GitHub.module.css";

type AgentsService = Pick<Agents, "snapshot" | "subscribe" | "save">;

/** Turns auto-fix on or off for the viewer's pull request in their Solo
 * chat, for a local agent in that chat. */
export function AutoFix({
  relay,
  agents,
  channelId,
  url: link,
  label,
  pull,
}: {
  relay: RelayData;
  agents: AgentsService;
  channelId: string;
  url: string;
  label: string;
  pull: PullChecklist;
}) {
  const state = useSyncExternalStore(relay.subscribe, relay.snapshot);
  // The URL github_watch_pr keys its watch by, so both find the same one.
  const url = pullOf(link)?.url;
  return state.status === "ready" && url ? (
    <SessionAutoFix
      key={state.generation}
      session={state.session}
      agents={agents}
      channelId={channelId}
      url={url}
      label={label}
      pull={pull}
    />
  ) : null;
}

function SessionAutoFix({
  session,
  agents,
  channelId,
  url,
  label,
  pull,
}: {
  session: RelaySession;
  agents: AgentsService;
  channelId: string;
  url: string;
  label: string;
  pull: PullChecklist;
}) {
  const list = useChannelList(session.channels);
  const snapshot = useSyncExternalStore(agents.subscribe, agents.snapshot);
  const [watchId, setWatchId] = useState<string>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const notify = useToastNotification();
  useEffect(() => {
    let live = true;
    void slug(url).then((id) => live && setWatchId(id));
    return () => {
      live = false;
    };
  }, [url]);
  const channel = list.channels.find((item) => item.id === channelId);
  // Watches run only for agents this app runs, so only those can auto-fix.
  const candidates = snapshot.agents.filter(
    (agent) =>
      agent.place === "here" &&
      !agent.deleting &&
      !agent.unfinished &&
      channel?.members?.includes(agent.pubkey),
  );
  const watching = watchId
    ? candidates.find((agent) => activeWatch(agent, watchId))
    : undefined;
  const watch =
    watching && watchId ? activeWatch(watching, watchId) : undefined;
  // Only auto-fix's own watch counts as on; another watch of the agent's,
  // for another job, may only report on the pull request.
  const active =
    watch && watchId && isAutoFix(watch, watchId, channelId)
      ? watching
      : undefined;
  const other = watch && !active ? watching : undefined;
  const chosen =
    active ??
    candidates.find((agent) => agent.key === selected) ??
    other ??
    (candidates.length === 1 ? candidates[0] : undefined);
  if (
    !watchId ||
    channel?.channelType !== "solo" ||
    channel.archived ||
    channel.readOnly ||
    !pull.authored ||
    !["open", "draft"].includes(pull.state) ||
    !candidates.length
  )
    return null;
  const attentionOff = !!chosen && !chosen.attentionEnabled;
  async function change(on: boolean) {
    if (busy || !chosen || !watchId || !channel) return;
    setBusy(true);
    try {
      await agents.save(
        chosen.key,
        on
          ? enableAutoFix(chosen, watchId, { url, label, channel: channel.id })
          : disableAutoFix(chosen, watchId),
      );
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : `Couldn’t turn auto-fix ${on ? "on" : "off"}. Try again.`,
        "error",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.autoFix}>
      <span className={styles.pullActionNote}>
        {active && attentionOff
          ? `Attention is off, so ${active.name} isn’t fixing anything. Turn it on in Settings → Plugins, or turn auto-fix off.`
          : active
            ? `${active.name} is fixing failing checks and review feedback as they come in.`
            : attentionOff
              ? "Turn on Attention in Settings → Plugins to use auto-fix."
              : other && chosen === other
                ? `${other.name} already watches this pull request for another job. Auto-fix moves that watch here and has it fix failing checks and review feedback.`
                : "Let an agent fix failing checks and review feedback as they come in."}
      </span>
      <span className={styles.resolutionAction}>
        {!active && candidates.length > 1 && (
          <Select
            label="Agent"
            variant="inline"
            size="sm"
            value={selected}
            placeholder="Choose agent"
            disabled={busy}
            groups={[
              {
                label: "Chat agents",
                options: candidates.map((agent) => ({
                  value: agent.key,
                  label: agent.name,
                })),
              },
            ]}
            onValueChange={setSelected}
          />
        )}
        <Switch
          label="Auto-fix"
          checked={!!active}
          disabled={busy || !chosen || (!active && attentionOff)}
          onCheckedChange={(on) => void change(on)}
        />
      </span>
    </div>
  );
}
