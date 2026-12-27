// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { Agents } from "../../../features/agents/service";
import { writeView } from "../../../shared/view-state";
import {
  bindOnboardingInstructions,
  firstAgenticInstructions,
  FOLLOW_UP_WATCH,
  onboardingInstructions,
  retireScriptedOnboarding,
} from "./instructions";

afterEach(() => localStorage.clear());

const agent = "b".repeat(64);
const scope = "https://test.example:viewer";
const community = "wss://test.example";
const solo = "55555555-5555-4555-8555-555555555555";
const other = "66666666-6666-4666-8666-666666666666";

function hosted(saved = "", { lose = false, missing = false } = {}) {
  let held = saved;
  const instructions = {
    get: vi.fn(async () => held),
    set: vi.fn(async (text: string, base: string) => {
      if (held !== base) throw new Error("changed");
      if (!lose) held = text;
    }),
  };
  return {
    agents: {
      hostedInstructions: () => (missing ? undefined : instructions),
    } as unknown as Pick<Agents, "hostedInstructions">,
    instructions,
    held: () => held,
  };
}

const bind = (h: ReturnType<typeof hosted>, chat = solo) =>
  bindOnboardingInstructions({
    agents: h.agents,
    scope,
    agent,
    community,
    chat,
    signal: new AbortController().signal,
  });

it("saves the steps bound to the Solo over empty instructions, confirms them by reading back, and resumes with the exact same text", async () => {
  const h = hosted();
  await bind(h);
  expect(h.instructions.set).toHaveBeenCalledExactlyOnceWith(
    h.held(),
    "",
    expect.any(AbortSignal),
  );
  expect(h.held()).toContain(
    `only in your direct message ${solo} with the owner in ${community}, and only until onboarding is complete`,
  );
  const text = h.held();
  // Interrupted after the write: the same text is reused.
  await bind(h);
  expect(h.instructions.set).toHaveBeenCalledOnce();
  // Interrupted before the write: the saved text is written, not a new one.
  const fresh = hosted();
  await bind(fresh);
  expect(fresh.held()).toBe(text);
});

it("stops without writing on another Solo, other instructions, a missing capability or a failed read-back", async () => {
  await bind(hosted());
  await expect(bind(hosted(), other)).rejects.toThrow(
    "Your agent’s onboarding is set up for another chat.",
  );
  localStorage.clear();
  const owned = hosted("Answer in French.");
  await expect(bind(owned)).rejects.toThrow(
    "Your agent already has other instructions",
  );
  expect(owned.instructions.set).not.toHaveBeenCalled();
  expect(owned.held()).toBe("Answer in French.");
  await expect(bind(hosted("", { missing: true }))).rejects.toThrow(
    "Your agent’s onboarding can’t be set up from here.",
  );
  localStorage.clear();
  await expect(bind(hosted("", { lose: true }))).rejects.toThrow(
    "Your agent’s onboarding couldn’t be saved. Try again.",
  );
});
const legacy = `[Onboarding, private demo] These steps apply only in your direct message ${solo} with the owner in ${community}, and only until 2026-12-17T00:00:00.000Z. 1. You greeted the owner and asked "What would you like to call me?".`;
const bindLegacy = () =>
  writeView(scope, `onboarding-bound.v1:${agent}`, {
    chat: solo,
    text: legacy,
  });
const retire = (h: ReturnType<typeof hosted>) =>
  retireScriptedOnboarding({
    agents: h.agents,
    scope,
    agent,
    community,
    chat: solo,
    signal: new AbortController().signal,
  });

it("replaces an earlier scripted text only while the agent still holds it unedited, whatever its old expiry", async () => {
  bindLegacy();
  const h = hosted(legacy);
  await retire(h);
  expect(h.instructions.set).toHaveBeenCalledExactlyOnceWith(
    onboardingInstructions(community, solo),
    legacy,
    expect.any(AbortSignal),
  );
  // Confirmed by reading back, then done: a later start reads nothing again.
  expect(h.instructions.get).toHaveBeenCalledTimes(2);
  await retire(h);
  expect(h.instructions.get).toHaveBeenCalledTimes(2);

  // A failed or uncertain write keeps the earlier binding to try again from.
  for (const failure of ["rejects", "lost"] as const) {
    localStorage.clear();
    bindLegacy();
    const flaky = hosted(legacy, { lose: failure === "lost" });
    if (failure === "rejects")
      flaky.instructions.set.mockRejectedValueOnce(new Error("offline"));
    await expect(retire(flaky)).rejects.toThrow();
    expect(flaky.held()).toBe(legacy);
    const recovered = hosted(legacy);
    await retire(recovered);
    expect(recovered.held()).toBe(onboardingInstructions(community, solo));
  }
  // A write that landed though its answer was lost is recorded, not repeated.
  localStorage.clear();
  bindLegacy();
  const landed = hosted(onboardingInstructions(community, solo));
  await retire(landed);
  expect(landed.instructions.set).not.toHaveBeenCalled();
  await retire(landed);
  expect(landed.instructions.get).toHaveBeenCalledOnce();

  localStorage.clear();
  bindLegacy();
  const edited = hosted(`${legacy} Answer in French.`);
  await retire(edited);
  await retire(edited);
  expect(edited.instructions.set).not.toHaveBeenCalled();
  expect(edited.held()).toBe(`${legacy} Answer in French.`);

  localStorage.clear();
  bindLegacy();
  const cleared = hosted("");
  await retire(cleared);
  expect(cleared.instructions.set).not.toHaveBeenCalled();

  // An interrupted setup bound to the old text, not greeted yet, binds the
  // new one over it.
  localStorage.clear();
  bindLegacy();
  const pending = hosted(legacy);
  await bind(pending);
  expect(pending.held()).toBe(onboardingInstructions(community, solo));

  // Another device's binding, or none at all, is left alone.
  localStorage.clear();
  const unbound = hosted(legacy);
  await retire(unbound);
  expect(unbound.instructions.get).not.toHaveBeenCalled();
});

const fiveMinuteInstructions = onboardingInstructions(
  community,
  solo,
).replaceAll("interval_secs 86400", "interval_secs 300");

it.each([
  ["initial conversational", firstAgenticInstructions(community, solo)],
  ["guided draft", fiveMinuteInstructions],
  [
    "guided preview",
    fiveMinuteInstructions.replace(
      "[Onboarding]",
      "[Onboarding, private demo]",
    ),
  ],
])(
  "upgrades unedited %s instructions after greeting and keeps owner edits",
  async (_version, first) => {
    const wanted = onboardingInstructions(community, solo);
    const bindFirst = (text = first) =>
      writeView(scope, `onboarding-bound.v1:${agent}`, {
        chat: solo,
        text,
        agentic: true,
      });
    bindFirst();
    const h = hosted(first);
    await retire(h);
    expect(h.held()).toBe(wanted);
    expect(h.instructions.set).toHaveBeenCalledExactlyOnceWith(
      wanted,
      first,
      expect.any(AbortSignal),
    );
    await retire(h);
    expect(h.instructions.set).toHaveBeenCalledOnce();

    // Edited on the agent since: theirs, now and on every later start.
    localStorage.clear();
    bindFirst();
    const edited = hosted(`${first} Answer in French.`);
    await retire(edited);
    await retire(edited);
    expect(edited.instructions.set).not.toHaveBeenCalled();
    expect(edited.held()).toBe(`${first} Answer in French.`);

    // An earlier build recorded the owner's edit as its binding: it stays,
    // without even reading the agent.
    localStorage.clear();
    bindFirst("Answer in French.");
    const owned = hosted("Answer in French.");
    await retire(owned);
    await retire(owned);
    expect(owned.instructions.get).not.toHaveBeenCalled();
    expect(owned.held()).toBe("Answer in French.");

    // Not yet greeted, bound to the first agentic text: the new text is bound.
    localStorage.clear();
    bindFirst();
    const pending = hosted(first);
    await bind(pending);
    expect(pending.held()).toBe(wanted);
  },
);

it("states the workflow's outcomes and safeguards, leaving the wording to the agent", () => {
  const text = onboardingInstructions(community, solo).replace(/\s+/g, " ");
  expect(text).toContain(
    `only in your direct message ${solo} with the owner in ${community}, and only until onboarding is complete or they ask to stop or opt out.`,
  );
  // No scripted lines, fixed expiry or keyword triggers.
  expect(text).not.toMatch(/"[^"]*\?"/);
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  expect(text).toContain("no step has fixed wording");
  expect(text).toContain(
    "Answering or declining a step moves on to the next; neither completes onboarding.",
  );
  // Naming through the scoped tool, confirmed only by its success.
  expect(text).toContain("profile_name_set");
  expect(text).toContain("say it's saved only after it reports success");
  expect(text).toContain("If you can't tell whether they offered a name, ask.");
  // The picker through its own action, also for a yes in plain words; a
  // save resumes the agent with no message from the owner.
  expect(text).toContain("avatar_picker_offer");
  expect(text).toContain(
    "If they say yes to an offer made in plain words, call avatar_picker_offer then.",
  );
  expect(text).toContain(
    "when they save one, Buzz gives you a turn of your own with no message from them",
  );
  // Gate one: a channel for their work, created once they agree and only
  // counted on the tool's success.
  expect(text).toContain(
    "create it with channel_create only after they agree, and treat it as created only once channel_create reports success.",
  );
  expect(text).toContain(
    "Only name existing channels a read or search showed you they can access.",
  );
  // Gate two: a friend invited through the owner's own invite flow, counted
  // only once they say they sent it; never sent or shared by the agent.
  expect(text).toContain("You can't send an invitation yourself");
  expect(text).toContain(
    "adding someone who already belongs here to a channel with member_add is not one.",
  );
  expect(text).toContain(
    "Ask who they'd like to invite and how they'll send it, then walk them through sending it to that person that way with Invite to community, in the community picker or in Membership.",
  );
  expect(text).toContain("Never share or send an invite yourself.");
  expect(text).toContain(
    "The invitation counts only once they tell you they actually sent it: a link they created or copied is not enough.",
  );
  expect(text).toContain(
    "If they'd rather invite someone later, give them space.",
  );
  // Both gates, and only both, complete it; anything short of that keeps it
  // open; a stop ends it at once.
  expect(text).toContain(
    "Onboarding is complete only when both have happened: a channel for their work created, and a friend invited, as they told you.",
  );
  expect(text).toContain(
    "Nothing else completes it, not a tour, a suggestion, a question you asked, or one of the two alone",
  );
  expect(text).toContain(
    `Once both are done, remove ${FOLLOW_UP_WATCH} and the Interest onboarding`,
  );
  expect(text).toContain(
    "If they ask to stop or opt out at any point, do the same at once.",
  );
  // One reminder, on whatever was last asked: an offer or a clarifying
  // question counts, a declined or deferred one doesn't.
  expect(text).toContain(
    "Each message that asks them something onboarding waits on is the pending prompt, your greeting, an offer, a choice and a clarifying question included, while a question they declined or put off is not: send it with final set to false",
  );
  expect(text).toContain("take the event id the send returns");
  expect(text).toContain(
    "If the send reports failed or indeterminate, read this chat to find whether it was posted",
  );
  // Each prompt sets the reminder up from what exists now: an agent an
  // earlier version greeted may have removed both too early, and a removed
  // timer can't be rearmed.
  expect(text).toContain(
    "Go by what exists now, not by what you did before, since an earlier version may have removed both too early",
  );
  expect(text).toContain(
    `check the Interest onboarding with interest_show and the timer ${FOLLOW_UP_WATCH} with watch_show. If the Interest is missing, create it with interest_set. If the timer is missing, add it with watch_add for that Interest, to this chat, with interval_secs 86400 and max_occurrences 1; only if it exists, move it with watch_rearm, interval_secs 86400 and max_occurrences one more than its used occurrences.`,
  );
  expect(text).not.toContain("The first time, create the Interest");
  expect(text).toContain("it names that event id and what it asks");
  expect(text).toContain(
    "to send nothing if the owner or you wrote anything after that message, if they asked to stop, or if onboarding has moved past it",
  );
  expect(text).toContain("each unanswered prompt gets at most one nudge");
  expect(text).toContain(
    "Never ask again about something they declined or put off unless they bring it up.",
  );
  expect(text).toContain("Never post as the owner.");
  // The earlier text ended onboarding at the first action.
  expect(firstAgenticInstructions(community, solo)).toContain(
    "Onboarding is complete once that first action is under way.",
  );
  expect(text).not.toContain("complete once that first action is under way");
  expect(text.length).toBeLessThan(20_000);
});
