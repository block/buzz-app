import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type {
  LinkedSource,
  LinkedSourceAccess,
} from "../conversation/contracts";
import { buzzLinkDestinations } from "../messages/chat-cards";
import type { MentionRecipient } from "../messages/mention-draft";
import type { RelaySession } from "../relay/session";
import type { Contribution } from "../../plugins/contributions";
import type { LinkedChat } from "./linked-chat";
import {
  LockIcon,
  NoteIcon,
  WarningCircleIcon,
} from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { Switch } from "../../shared/design-system/ui/Switch";
import styles from "../messages/OutsideMentions.module.css";

/** Which provider revision and source a choice was made for: a choice made
 * for one never carries to another. */
export const linkedSourceIdentity = (
  provider: Contribution<LinkedSource>,
  source: LinkedChat,
) =>
  JSON.stringify([
    provider.key,
    provider.revision,
    source.channelId,
    source.link,
  ]);

/** Whether the draft still links to the source: a link destination, not
 * a label, code or quote that happens to hold its URL. */
export const linksTo = (text: string, source: LinkedChat) =>
  buzzLinkDestinations(text).includes(source.link);

/** The agents switched on to share with, for the provider revision and
 * source they were chosen under. */
export type LinkedShares = Readonly<{
  identity: string;
  agents: readonly string[];
}>;

const refuseEnter = (event: KeyboardEvent) => {
  if (event.key === "Enter") event.preventDefault();
};

/**
 * Above a linked Solo draft: the agents it addresses that can't open its
 * source. Each one the viewer can share with has its own Share when I send
 * switch, off until switched on; `shares` holds those switched on for agents
 * still addressed, while the draft links to the source, for the start to read.
 * Others get the line alone. Render it keyed by `linkedSourceIdentity`.
 */
export function LinkedSourceNotice({
  session,
  source,
  provider,
  addressed,
  text,
  sending,
  shares,
}: {
  session: RelaySession;
  source: LinkedChat;
  provider: Contribution<LinkedSource>;
  addressed: readonly MentionRecipient[];
  text: string;
  sending: boolean;
  shares: RefObject<LinkedShares | undefined>;
}) {
  const id = useId();
  const identity = linkedSourceIdentity(provider, source);
  const choices = useSyncExternalStore(
    session.agentChoices.subscribe,
    session.agentChoices.snapshot,
  );
  const linked = linksTo(text, source);
  const agents = linked
    ? addressed.filter((person) =>
        choices.selectable.some((agent) => agent.pubkey === person.pubkey),
      )
    : [];
  const keys = agents.map((person) => person.pubkey).join(",");
  // One read per agent for the draft's life; the start's write checks again.
  // A failed read isn't kept: it's asked again when the agents change.
  const [access, setAccess] = useState<
    Readonly<Record<string, LinkedSourceAccess | "failed">>
  >({});
  const requested = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const [on, setOn] = useState<readonly string[]>([]);
  const [retries, setRetries] = useState(0);
  // Reads belong to this notice's life, not to one set of agents: changing
  // who the draft addresses never cancels a read still wanted.
  const reads = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    reads.current = controller;
    requested.current = new Set();
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = reads.current;
    if (!controller) return;
    const present = keys ? keys.split(",") : [];
    // Try again, or the agents changing, reads failed ones afresh.
    void retries;
    const retry = present.filter((key) => failed.current.has(key));
    for (const key of retry) {
      failed.current.delete(key);
      requested.current.delete(key);
    }
    if (retry.length)
      setAccess((current) => {
        const next = { ...current };
        for (const key of retry) delete next[key];
        return next;
      });
    for (const key of present) {
      if (requested.current.has(key)) continue;
      requested.current.add(key);
      void provider
        .access(session, source, key, controller.signal)
        .then(
          (result): LinkedSourceAccess | "failed" => result,
          (): "failed" => "failed",
        )
        .then((result) => {
          if (controller.signal.aborted) return;
          if (result === "failed") failed.current.add(key);
          setAccess((current) => ({ ...current, [key]: result }));
        });
    }
    // A choice covers an agent only while it stays addressed: dropped and
    // tagged again, it asks again.
    setOn((current) =>
      current.every((key) => present.includes(key))
        ? current
        : current.filter((key) => present.includes(key)),
    );
  }, [keys, provider, session, source, retries]);
  const missing = agents.filter(
    (person) =>
      access[person.pubkey] !== undefined && access[person.pubkey] !== "member",
  );
  const agreedKeys = missing
    .filter(
      (person) =>
        access[person.pubkey] === "grantable" && on.includes(person.pubkey),
    )
    .map((person) => person.pubkey)
    .join(",");
  useLayoutEffect(() => {
    shares.current = {
      identity,
      agents: agreedKeys ? agreedKeys.split(",") : [],
    };
    return () => {
      if (shares.current?.identity === identity) shares.current = undefined;
    };
  }, [shares, identity, agreedKeys]);
  if (!missing.length) return null;
  return (
    <fieldset
      className={`${styles.strip} text-body-sm`}
      aria-label="Agents who can't open this source"
      data-linked-source-notice=""
    >
      {missing.map((person) => {
        const state = access[person.pubkey];
        const grantable = state === "grantable";
        const shared = grantable && on.includes(person.pubkey);
        const control = `${id}-${person.pubkey}`;
        return (
          <div
            key={person.pubkey}
            className={styles.row}
            data-linked-source-agent={person.pubkey}
            data-on={shared || undefined}
          >
            <span className={styles.icon} aria-hidden="true">
              {shared ? (
                <NoteIcon size={16} />
              ) : state === "failed" ? (
                <WarningCircleIcon size={16} />
              ) : (
                <LockIcon size={16} />
              )}
            </span>
            <span className={styles.text}>
              {shared ? (
                <>
                  <strong>{person.name}</strong> will be able to read{" "}
                  {provider.label} when you send.
                </>
              ) : grantable ? (
                <>
                  <strong>{person.name}</strong> can't open {provider.label}{" "}
                  yet.
                </>
              ) : state === "failed" ? (
                <>
                  Couldn't check whether <strong>{person.name}</strong> can open{" "}
                  {provider.label}.
                </>
              ) : (
                <>
                  <strong>{person.name}</strong> can't open {provider.label}.
                  Ask its owner to share it.
                </>
              )}
            </span>
            {state === "failed" ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={sending}
                onClick={() => setRetries((count) => count + 1)}
              >
                Try again
              </Button>
            ) : grantable ? (
              <span className={styles.toggle}>
                <label htmlFor={control}>Share when I send</label>
                <Switch
                  id={control}
                  aria-label={`Share with ${person.name} when I send`}
                  checked={shared}
                  disabled={sending}
                  onKeyDown={refuseEnter}
                  onCheckedChange={(checked) =>
                    setOn((current) =>
                      checked
                        ? [...current, person.pubkey]
                        : current.filter((key) => key !== person.pubkey),
                    )
                  }
                />
              </span>
            ) : null}
          </div>
        );
      })}
    </fieldset>
  );
}
