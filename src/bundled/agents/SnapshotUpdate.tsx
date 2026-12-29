// Import as: a snapshot file makes a new agent, or updates one of yours in
// place, keeping its key, chats and channels.
import { useState } from "react";
import type { SnapshotDefinition } from "../../features/agents/agent-share";
import type { Agent } from "../../features/agents/service";
import {
  type AttentionEntry,
  loadProblem,
  type SnapshotUpdate,
} from "../../features/agents/snapshot-update";
import { Accordion } from "../../shared/design-system/ui/Accordion";
import { PreferenceRow } from "../../shared/design-system/ui/PreferenceRow";
import { Select } from "../../shared/design-system/ui/Select";
import { publicKeyLabels } from "../../shared/identity/public-key";

/** The agent a file most likely updates: the only one with its name. */
function sameNamed(agents: readonly Agent[], name: string) {
  const named = agents.filter((agent) => agent.name === name);
  return named.length === 1 ? named[0]?.key : undefined;
}

/** The one of `agents` that `shared` updates, or none for a new agent. `agent`
 * is held as it was when picked, or once it had loaded, so an edit made since
 * shows as a difference from `live` instead of being overwritten unseen. */
export function useImportTarget(
  agents: readonly Agent[],
  shared: SnapshotDefinition,
) {
  const [key, setKey] = useState(() => sameNamed(agents, shared.name) ?? "");
  const [held, hold] = useState<Agent>();
  const live = agents.find((agent) => agent.key === key);
  const ready = live && !loadProblem(live, shared);
  if (ready && !held) hold(live);
  const pick = (next: string) => {
    setKey(next);
    hold(undefined);
  };
  return { key, pick, target: live && { agent: held ?? live, live } };
}

/** Each agent's name, with a short key where another has the same name. */
function optionLabels(agents: readonly Agent[]) {
  const alike = agents.filter((agent) =>
    agents.some((other) => other !== agent && other.name === agent.name),
  );
  const keys = publicKeyLabels(alike.map((agent) => agent.pubkey));
  return agents.map((agent) => ({
    value: agent.key,
    label: [agent.name, keys.get(agent.pubkey)].filter(Boolean).join(" · "),
  }));
}

/** Chooses a new agent (`""`) or the key of one of `agents` to update. */
export function ImportTarget({
  agents,
  value,
  disabled,
  onChange,
}: {
  agents: readonly Agent[];
  value: string;
  disabled: boolean;
  onChange(key: string): void;
}) {
  return (
    <PreferenceRow
      title="Import as"
      trailing={
        <Select
          label="Import as"
          variant="compact"
          align="end"
          value={value}
          disabled={disabled}
          groups={[
            { label: "", options: [{ value: "", label: "New agent" }] },
            { label: "Update", options: optionLabels(agents) },
          ]}
          onValueChange={onChange}
        />
      }
    />
  );
}

const NO_ATTENTION: NonNullable<SnapshotUpdate["attention"]> = {
  added: [],
  changed: [],
  removed: [],
};

const list = (items: readonly string[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(items);

/** What the owner knows an Interest or watch by: its title or name, or its ID. */
export function attentionTitle({ slug, value }: AttentionEntry) {
  const named = "title" in value ? value.title : "name" in value && value.name;
  return named || slug.slice(slug.indexOf("/") + 1);
}

/** One sentence naming what `verb` happens to, or none. */
const sentence = (verb: string, what: readonly string[]) =>
  what.length ? [`${verb} ${list(what)}.`] : [];

const withKind = (entry: AttentionEntry) =>
  `${entry.value.type === "interest" ? "Interest" : "watch"} ${attentionTitle(entry)}`;

/** What updating the agent called `name` from the file changes, to review. */
export function UpdateChanges({
  name,
  plan,
}: {
  name: string;
  plan: SnapshotUpdate;
}) {
  const { added, changed, removed } = plan.attention ?? NO_ATTENTION;
  const changes = [
    ...sentence("Changes its", plan.fields),
    ...sentence("Adds", added.map(withKind)),
    ...sentence("Replaces", changed.map(withKind)),
    ...sentence("Removes", removed.map(withKind)),
  ];
  const lines = [
    ...(changes.length ? changes : [`${name} already matches this file.`]),
    changes.length > 0 && "Its key, chats and channels stay.",
    !plan.attention &&
      "The file has no attention, so its Interests and watches stay as they are.",
    plan.modelDiffers &&
      "The file names another harness or model; change it in the agent's Settings.",
  ].filter(Boolean);
  return (
    <>
      <p className="m-0 text-body-sm text-secondary">{lines.join(" ")}</p>
      <WrittenInstructions entries={[...added, ...changed]} />
    </>
  );
}

/** What each Interest and timer the update writes tells the agent, to open. */
function WrittenInstructions({
  entries,
}: {
  entries: readonly AttentionEntry[];
}) {
  const items = entries.flatMap((entry) => {
    const { slug, value } = entry;
    const [what, text] =
      value.type === "interest"
        ? ["instructions", value.instructions]
        : value.type === "timer"
          ? ["prompt", value.prompt]
          : [];
    if (!text) return [];
    return {
      value: slug,
      title: `${attentionTitle(entry)} ${what}`,
      content: (
        <p className="m-0 whitespace-pre-wrap text-body-sm text-secondary">
          {text}
        </p>
      ),
    };
  });
  return items.length > 0 && <Accordion items={items} />;
}
