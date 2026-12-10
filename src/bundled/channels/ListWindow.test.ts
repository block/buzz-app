import { describe, expect, it } from "vitest";
import type { ChannelSummary } from "../../features/relay/contracts";
import { sidebarSections } from "./sidebar-sections";
import { sideSections } from "./ListWindow";

const channel = (id: string, channelType: string, at: number) =>
  ({
    id,
    name: id,
    channelType,
    lastActivityAt: at,
    createdAt: 0,
  }) as unknown as ChannelSummary;

describe("sideSections", () => {
  const channels = [
    channel("agents-a", "solo", 1),
    channel("agents-b", "solo", 9),
    channel("loose-solo", "solo", 5),
    channel("team", "stream", 5),
  ];
  const preferences = {
    sections: [{ id: "agents", name: "Agents" }],
    assignments: { "agents-a": "agents", "agents-b": "agents", team: "agents" },
    starred: [],
  } as unknown as Parameters<typeof sidebarSections>[1];

  it("keeps only the chosen sections, with their names and members", () => {
    const shown = sideSections(sidebarSections(channels, preferences), [
      "group:agents",
    ]);
    expect(shown.map((section) => section.title)).toEqual(["Agents"]);
    expect(shown[0]?.rows.map((row) => row.id).sort()).toEqual([
      "agents-a",
      "agents-b",
      "team",
    ]);
  });

  it("can hold several sections, Solo included", () => {
    const shown = sideSections(sidebarSections(channels, preferences), [
      "solo",
      "group:agents",
    ]);
    expect(shown.map((section) => section.key).sort()).toEqual([
      "group:agents",
      "solo",
    ]);
  });
});
