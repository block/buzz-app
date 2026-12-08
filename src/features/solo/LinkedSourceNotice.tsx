import {
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type {
  LinkedSource,
  LinkedSourceAccess,
} from "../conversation/contracts";
import type { MentionRecipient } from "../messages/mention-draft";
import type { RelaySession } from "../relay/session";
import type { LinkedChat } from "./linked-chat";
import { LockIcon, NoteIcon } from "../../shared/design-system/icons";
import { Switch } from "../../shared/design-system/ui/Switch";
import styles from "../messages/OutsideMentions.module.css";

const refuseEnter = (event: KeyboardEvent) => {
  if (event.key === "Enter") event.preventDefault();
};

/**
 * Above a linked Solo draft: the agents it addresses that can't open its
 * source. Each one the viewer can share with has its own Share when I send
 * switch, off until switched on; `shares` holds those switched on for agents
 * still addressed, while the source link is in the text, for the start to
 * read. Others get the line alone.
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
  provider: LinkedSource;
  addressed: readonly MentionRecipient[];
  text: string;
  sending: boolean;
  shares: RefObject<readonly string[]>;
}) {
  const id = useId();
  const choices = useSyncExternalStore(
    session.agentChoices.subscribe,
    session.agentChoices.snapshot,
  );
  const linked = text.includes(source.link);
  const agents = linked
    ? addressed.filter((person) =>
        choices.selectable.some((agent) => agent.pubkey === person.pubkey),
      )
    : [];
  const keys = agents.map((person) => person.pubkey).join(",");
  // One read per agent for the draft's life; the start's write checks again.
  const [access, setAccess] = useState<
    Readonly<Record<string, LinkedSourceAccess>>
  >({});
  const [on, setOn] = useState<readonly string[]>([]);
  useEffect(() => {
    const unread = keys.split(",").filter((key) => key && !(key in access));
    if (!unread.length) return;
    const controller = new AbortController();
    for (const key of unread)
      void provider
        .access(session, source, key, controller.signal)
        .then(
          (result) => result,
          () => "blocked" as const,
        )
        .then((result) => {
          if (!controller.signal.aborted)
            setAccess((current) => ({ ...current, [key]: result }));
        });
    return () => controller.abort();
  }, [keys, access, provider, session, source]);
  // A choice covers an agent only while it stays addressed: dropped and
  // tagged again, it asks again.
  useEffect(() => {
    const present = keys.split(",");
    setOn((current) =>
      current.every((key) => present.includes(key))
        ? current
        : current.filter((key) => present.includes(key)),
    );
  }, [keys]);
  const missing = agents.filter(
    (person) =>
      access[person.pubkey] === "grantable" ||
      access[person.pubkey] === "blocked",
  );
  shares.current = missing
    .filter(
      (person) =>
        access[person.pubkey] === "grantable" && on.includes(person.pubkey),
    )
    .map((person) => person.pubkey);
  if (!missing.length) return null;
  return (
    <fieldset
      className={`${styles.strip} text-body-sm`}
      aria-label="Agents who can't open this source"
      data-linked-source-notice=""
    >
      {missing.map((person) => {
        const grantable = access[person.pubkey] === "grantable";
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
              {shared ? <NoteIcon size={16} /> : <LockIcon size={16} />}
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
              ) : (
                <>
                  <strong>{person.name}</strong> can't open {provider.label}.
                  Ask its owner to share it.
                </>
              )}
            </span>
            {grantable ? (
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
