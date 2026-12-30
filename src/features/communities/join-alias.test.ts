// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

vi.mock("./api", () => ({
  communityRequest: vi.fn(),
  inspectProfile: vi.fn(),
  publishProfile: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  localStorage.clear();
});

const viewer = "a".repeat(64);
const profile = { name: "Ada", picture: "", about: "" };

it("holds a configured community ID's join under its relay's scope, keeping the ID as the membership", async () => {
  vi.stubEnv(
    "VITE_BUZZ_COMMUNITY_ALIASES",
    JSON.stringify({ primary: "wss://primary.example" }),
  );
  const { inspectProfile } = await import("./api");
  const { completeJoin } = await import("./join");
  const { createJoinJournal } = await import("./join-journal");
  const { defaultHeldUntil, holdFreshJoins } = await import(
    "../channels/default-hold"
  );
  const { communityDestination } = await import("./destination");
  vi.mocked(inspectProfile)
    .mockResolvedValueOnce({
      existing: {},
      profile: { name: "", picture: "", about: "" },
      exists: false,
    })
    .mockResolvedValueOnce({ existing: profile, profile, exists: true });
  const joined = vi.fn();
  const stop = holdFreshJoins();
  try {
    await expect(
      completeJoin({
        community: "primary",
        membership: { id: "primary", name: "primary.example" },
        found: {
          existing: {},
          profile: { name: "", picture: "", about: "" },
          exists: false,
        },
        journal: createJoinJournal(viewer),
        publish: profile,
        communities: {
          joined,
          snapshot: () => ({ profile, viewer }) as never,
        },
        current: () => true,
        covered: () => "signup-session",
      }),
    ).resolves.toBe(true);
  } finally {
    stop();
  }
  expect(joined).toHaveBeenCalledWith(
    { id: "primary", name: "primary.example" },
    expect.anything(),
  );
  expect(
    defaultHeldUntil(`${communityDestination("primary").url}:${viewer}`),
  ).toBeDefined();
});
