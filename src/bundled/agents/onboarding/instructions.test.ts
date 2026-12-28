// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { Agents } from "../../../features/agents/service";
import {
  bindOnboardingInstructions,
  onboardingInstructions,
  SetupStopped,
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
  // Saved for this DM in this community, and for no other DM.
  expect(h.held()).toContain(solo);
  expect(h.held()).toContain(community);
  expect(h.held()).toBe(onboardingInstructions(community, solo));
  expect(h.held()).not.toBe(onboardingInstructions(community, other));
  const text = h.held();
  // Interrupted after the write: the same text is reused.
  await bind(h);
  expect(h.instructions.set).toHaveBeenCalledOnce();
  // A fresh retry writes the same prompt for the same DM.
  const fresh = hosted();
  await bind(fresh);
  expect(fresh.held()).toBe(text);
});

it("stops without writing on another Solo, other instructions or a failed read-back", async () => {
  const bound = hosted(onboardingInstructions(community, solo));
  await expect(bind(bound, other)).rejects.toBeInstanceOf(SetupStopped);
  expect(bound.instructions.set).not.toHaveBeenCalled();
  expect(bound.held()).toBe(onboardingInstructions(community, solo));
  const owned = hosted("Answer in French.");
  await expect(bind(owned)).rejects.toBeInstanceOf(SetupStopped);
  expect(owned.instructions.set).not.toHaveBeenCalled();
  expect(owned.held()).toBe("Answer in French.");
  localStorage.clear();
  // A read-back that doesn't show them fails in a way setup retries.
  const lost = await bind(hosted("", { lose: true })).catch(
    (error: unknown) => error,
  );
  expect(lost).toBeInstanceOf(Error);
  expect(lost).not.toBeInstanceOf(SetupStopped);
});
