import { useEffect, useRef, useState } from "react";
import type { Host } from "../../features/host/service";
import type { RelaySession } from "../../features/relay/session";
import { Button } from "../../shared/design-system/ui/Button";
import { SwitchPreferenceRow } from "../../shared/design-system/ui/SwitchPreferenceRow";
import type { AgentKeys } from "./agent-keys";
import { ErrorText, message } from "./fields";
import { type AddPolicy, readAddPolicy, useAddPolicy } from "./integrations";
import styles from "./Webhooks.module.css";

const DESCRIPTIONS = {
  anyone:
    "Everyone sees it when they add an integration to a channel. If you turn this off, only you can add it to more channels.",
  owner_only:
    "Not listed, and only you can add it to more channels. Channels that already use it keep it.",
  nobody:
    "Not listed, and nobody can add it to more channels. Channels that already use it keep it.",
  unset:
    "Not listed by default. Other people can still add it from Show all integrations.",
  unknown: "",
};

/** Whether the integration is offered to other channels. The sender's own
 * add policy holds this, so turning it off also restricts who can add it. */
export function ReuseSwitch({
  session,
  relay,
  agent,
  authorize,
  keys,
}: {
  session: RelaySession;
  relay: string;
  agent: string;
  authorize: NonNullable<Host["prepareRemoteAgentAuthorization"]>;
  keys: AgentKeys;
}) {
  const [revision, setRevision] = useState(0);
  const read = useAddPolicy(session, agent, revision);
  const [saved, setSaved] = useState<AddPolicy>();
  const [saving, setSaving] = useState<AddPolicy>();
  const [error, setError] = useState("");
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const mounted = new AbortController();
    lifetime.current = mounted;
    return () => mounted.abort();
  }, []);
  const policy = saved ?? read;

  async function save(next: AddPolicy) {
    if (saving) return;
    const { signal } = lifetime.current;
    setSaving(next);
    setError("");
    try {
      const authorization = await authorize(agent, signal);
      signal.throwIfAborted();
      await keys.attest(agent, authorization, relay, next);
      // A sign-in server that doesn't know this setting ignores it.
      if ((await readAddPolicy(session, agent, "strong")) !== next)
        throw new Error("The community’s sign-in server didn’t save it.");
      if (!signal.aborted) setSaved(next);
    } catch (reason) {
      if (signal.aborted) return;
      setError(`Couldn’t change this setting. ${message(reason)}`);
      // The change may still have gone through.
      setSaved(undefined);
      setRevision((count) => count + 1);
    } finally {
      if (!signal.aborted) setSaving(undefined);
    }
  }

  return (
    <section aria-label="Reuse" className={styles.section}>
      <SwitchPreferenceRow
        label="List for reuse"
        description={policy ? DESCRIPTIONS[policy] : ""}
        checked={(saving ?? policy) === "anyone"}
        disabled={!policy || policy === "unknown" || !!saving}
        onCheckedChange={(checked) =>
          void save(checked ? "anyone" : "owner_only")
        }
      />
      <ErrorText>{error}</ErrorText>
      {policy === "unknown" && (
        <>
          <ErrorText>
            {!error && "Couldn’t check whether this is listed for reuse."}
          </ErrorText>
          <div className={styles.buttons}>
            <Button
              variant="subtle"
              onClick={() => {
                setError("");
                setRevision((count) => count + 1);
              }}
            >
              Retry
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
