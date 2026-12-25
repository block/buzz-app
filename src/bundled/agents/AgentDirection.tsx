import { useState, useSyncExternalStore } from "react";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import {
  SettingsGroup,
  SettingsGroupExpand,
} from "../../shared/design-system/ui/SettingsGroup";
import { SwitchPreferenceRow } from "../../shared/design-system/ui/SwitchPreferenceRow";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import type { Agent, Agents } from "../../features/agents/service";
import { formatPublicKey } from "../../shared/identity/public-key";

type Props = Readonly<{
  agents: Pick<Agents, "save" | "snapshot" | "subscribe">;
  agent: Agent;
}>;

/** Who directs a local agent: its owner with their other agents and
 * workflows, or only its owner and the agents they name here. */
export function AgentDirection({ agents, agent }: Props) {
  const snapshot = useSyncExternalStore(agents.subscribe, agents.snapshot);
  const notify = useToastNotification();
  const [pending, setPending] = useState(false);
  const named = agent.direction?.agents ?? [];
  // The owner's other agents, once each, and any named one no longer here.
  const others = new Map<string, string>();
  for (const other of snapshot.agents)
    if (other.owner === agent.owner && other.pubkey !== agent.pubkey)
      others.set(other.pubkey, other.name);
  for (const pubkey of named)
    if (!others.has(pubkey))
      others.set(pubkey, formatPublicKey(pubkey) ?? pubkey);
  const save = (direction: NonNullable<Agent["direction"]> | null) => {
    setPending(true);
    void agents
      .save(agent.key, { direction })
      .catch((error: unknown) =>
        notify(
          error instanceof Error ? error.message : "Couldn't save",
          "error",
        ),
      )
      .finally(() => setPending(false));
  };
  return (
    <div className="mt-section-gap">
      <InlineHeader
        title="Who directs this agent"
        subtitle="On this device. It may still read what others write, and its watches may still wake it."
      />
      <SettingsGroup>
        <SwitchPreferenceRow
          label="Only me"
          description="Your other agents and workflows can't give it work."
          checked={!!agent.direction}
          disabled={pending}
          onCheckedChange={(on) => save(on ? { agents: [] } : null)}
        />
        <SettingsGroupExpand open={!!agent.direction && others.size > 0}>
          {[...others].map(([pubkey, name]) => (
            <SwitchPreferenceRow
              key={pubkey}
              label={`And ${name}`}
              checked={named.includes(pubkey)}
              disabled={pending}
              onCheckedChange={(on) =>
                save({
                  agents: on
                    ? [...named, pubkey]
                    : named.filter((key) => key !== pubkey),
                })
              }
            />
          ))}
        </SettingsGroupExpand>
      </SettingsGroup>
    </div>
  );
}
