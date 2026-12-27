// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { Agents } from "../../../features/agents/service";
import {
  bindOnboardingInstructions,
  FOLLOW_UP_WATCH,
  onboardingInstructions,
} from "./instructions";

const agent = "b".repeat(64);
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
  // A fresh retry writes the same prompt for the same DM.
  const fresh = hosted();
  await bind(fresh);
  expect(fresh.held()).toBe(text);
});

it("stops without writing on another Solo, other instructions, a missing capability or a failed read-back", async () => {
  const bound = hosted(onboardingInstructions(community, solo));
  await expect(bind(bound, other)).rejects.toThrow(
    "Your agent already has other instructions",
  );
  expect(bound.instructions.set).not.toHaveBeenCalled();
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
  expect(text).toContain("On a daily onboarding reminder");
  expect(text).not.toMatch(/watch_add|watch_rearm|interest_set/);
  expect(text).toContain("Never post as the owner.");
  expect(text.length).toBeLessThan(20_000);
});
