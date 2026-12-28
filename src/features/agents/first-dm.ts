import { readView } from "../../shared/view-state";

export const firstDmKey = "onboarding-first-dm.v1";

/** The first agent this device made on a new customer's first join, the DM
 * it greets them in, whether that greeting started, and whether that DM was
 * then opened for them, or they had gone elsewhere. */
export type FirstDm = Readonly<{
  agent: string;
  dm?: string;
  greeted?: true;
  opened?: true;
}>;

export function firstDm(scope: string): FirstDm | undefined {
  const saved = readView<unknown>(scope, firstDmKey, null);
  if (!saved || typeof saved !== "object" || !("agent" in saved)) return;
  const { agent, dm, greeted, opened } = saved as Record<string, unknown>;
  if (typeof agent !== "string") return;
  return {
    agent,
    ...(typeof dm === "string" ? { dm } : {}),
    ...(greeted === true ? { greeted: true as const } : {}),
    ...(opened === true ? { opened: true as const } : {}),
  };
}

/** The agent already greeted in this account’s first direct message. */
export function greetedFirstDmAgent(scope: string, channelId: string) {
  const record = firstDm(scope);
  return record?.greeted && record.dm === channelId ? record.agent : undefined;
}

const recognizers = new Set<(scope: string) => boolean>();

/** While on, and while `when` holds, `onboardingDmAgent` answers. */
export function recognizeFirstDm(when: (scope: string) => boolean) {
  const recognizer = (scope: string) => when(scope);
  recognizers.add(recognizer);
  return () => void recognizers.delete(recognizer);
}

/** `greetedFirstDmAgent` while the first-agent rollout is on for this
 * session; otherwise undefined, as before the rollout. */
export function onboardingDmAgent(scope: string, channelId: string) {
  return [...recognizers].some((recognizes) => recognizes(scope))
    ? greetedFirstDmAgent(scope, channelId)
    : undefined;
}
