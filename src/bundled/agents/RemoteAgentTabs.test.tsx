// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Agent, Agents } from "../../features/agents/types";
import { useState } from "react";
import { selfHostedSections, suggestions } from "./RemoteAgentTabs";

afterEach(cleanup);

/** The sections as the shared agent tabs show them: one panel at a time. */
function RemoteAgentTabs(props: Parameters<typeof selfHostedSections>[0]) {
  const sections = selfHostedSections(props);
  const [tab, setTab] = useState(sections[0]?.value);
  return (
    <>
      <div role="tablist">
        {sections.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            role="tab"
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {sections.find(({ value }) => value === tab)?.render()}
    </>
  );
}

const agent = {
  key: "b".repeat(64),
  pubkey: "b".repeat(64),
  name: "Scout",
  type: "buzz.goose/goose",
  place: "elsewhere",
  selfHosted: true,
  config: { instructions: "old" },
  configBase: { instructions: "head1" },
} as unknown as Agent;

function agents(
  teams: { id: string; name: string; members: string[] }[],
  addedTabs: Agents["addedTabs"] = () => [],
) {
  const snapshot = { teams };
  return {
    save: vi.fn(async () => {}),
    snapshot: () => snapshot,
    subscribe: () => () => {},
    configHistory: () => undefined,
    addedTabs,
  } as unknown as Agents;
}

it("adds the plugin tabs that take a self-hosted agent", () => {
  const tab = (key: string, when?: (agent: Agent) => boolean) => ({
    key,
    title: key,
    component: ({ agent }: { agent: Agent }) => (
      <p>{`${key} for ${agent.name}`}</p>
    ),
    ...(when && { when }),
  });
  const service = agents(
    [],
    () =>
      [
        tab("Attention", (agent) => !!agent.selfHosted),
        // One that says nothing shows for agents here only.
        tab("Memory"),
        tab("Local", (agent) => agent.place === "here"),
      ] as never,
  );
  render(<RemoteAgentTabs agents={service} agent={agent} type={undefined} />);
  expect(screen.queryByRole("tab", { name: "Memory" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "Local" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Attention" }));
  expect(screen.getByText("Attention for Scout")).toBeTruthy();
});

it("saves instructions as a revision of the head it opened", async () => {
  const service = agents([]);
  render(<RemoteAgentTabs agents={service} agent={agent} type={undefined} />);
  fireEvent.change(screen.getByLabelText("Instructions"), {
    target: { value: "new" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(service.save).toHaveBeenCalledWith(agent.key, {
      config: { instructions: "new" },
      base: { instructions: "head1" },
    }),
  );
});

it("lists the teams the agent is on", () => {
  render(
    <RemoteAgentTabs
      agents={agents([
        { id: "t", name: "Crew", members: [agent.pubkey] },
        { id: "u", name: "Other", members: [] },
      ])}
      agent={agent}
      type={undefined}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Teams" }));
  expect(screen.getByText("Crew")).toBeTruthy();
  expect(screen.queryByText("Other")).toBeNull();
});

it("saves twice in a row, each on the head the last save left", async () => {
  let base = { instructions: "head1" };
  const service = {
    ...agents([]),
    save: vi.fn(async () => {
      base = { instructions: `head${Number(base.instructions.slice(4)) + 1}` };
    }),
  } as unknown as Agents;
  const { rerender } = render(
    <RemoteAgentTabs agents={service} agent={agent} type={undefined} />,
  );
  const edit = async (value: string) => {
    fireEvent.change(screen.getByLabelText("Instructions"), {
      target: { value },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
    rerender(
      <RemoteAgentTabs
        agents={service}
        agent={{ ...agent, config: { instructions: value }, configBase: base }}
        type={undefined}
      />,
    );
  };
  await edit("one");
  await edit("two");
  expect(service.save).toHaveBeenLastCalledWith(agent.key, {
    config: { instructions: "two" },
    base: { instructions: "head2" },
  });
});

it("shows config that arrives while the form is clean", () => {
  const { rerender } = render(
    <RemoteAgentTabs
      agents={agents([])}
      agent={{ ...agent, config: {}, configProblem: "Waiting" } as Agent}
      type={undefined}
    />,
  );
  expect(
    (screen.getByLabelText("Instructions") as HTMLTextAreaElement).disabled,
  ).toBe(true);
  rerender(
    <RemoteAgentTabs agents={agents([])} agent={agent} type={undefined} />,
  );
  expect(
    (screen.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe("old");
});

it("waits, locked, until its config arrives", () => {
  const { configBase: _, ...waiting } = agent;
  render(
    <RemoteAgentTabs
      agents={agents([])}
      agent={waiting as Agent}
      type={undefined}
    />,
  );
  expect(
    (screen.getByLabelText("Instructions") as HTMLTextAreaElement).disabled,
  ).toBe(true);
  expect(screen.getByText(/Waiting for its config/)).toBeTruthy();
});

it("labels the synced settings and their choices in plain words", () => {
  const type = {
    syncedSettings: {
      schema: { model: "string", scope: ["thread", "channel"] },
    },
  } as never;
  render(
    <RemoteAgentTabs
      agents={agents([])}
      agent={{ ...agent, configBase: { settings: "s1" } } as Agent}
      type={type}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Identity" }));
  expect((screen.getByLabelText("Model") as HTMLInputElement).placeholder).toBe(
    "Server default",
  );
  expect(screen.getAllByText("Session scope").length).toBeGreaterThan(0);
  expect(screen.queryByText("scope")).toBeNull();
});

it("locks the instructions while a save is out, so a later edit isn't lost", async () => {
  let finish = () => {};
  const service = {
    ...agents([]),
    save: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
  } as unknown as Agents;
  render(<RemoteAgentTabs agents={service} agent={agent} type={undefined} />);
  const field = screen.getByLabelText("Instructions") as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "new" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(field.disabled).toBe(true));
  finish();
  await vi.waitFor(() => expect(field.disabled).toBe(false));
});

const goose = {
  syncedSettings: {
    schema: { model: "string", provider: "string", effort: "string" },
  },
} as never;
const listed = {
  version: 1 as const,
  agentType: "buzz.goose/goose",
  models: [
    { id: "m1", label: "Model one", provider: "p1", efforts: ["low", "high"] },
    { id: "m2", label: "Model two", provider: "p2" },
  ],
};

it("suggests the server's models and says what they are", async () => {
  const service = {
    ...agents([]),
    agentModels: vi.fn(async () => listed),
  } as unknown as Agents;
  render(
    <RemoteAgentTabs
      agents={service}
      agent={
        {
          ...agent,
          config: { model: "typed-own" },
          configBase: { settings: "s1" },
        } as Agent
      }
      type={goose}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Identity" }));
  await screen.findByText(/models its server last reported/);
  expect(screen.queryByText(/checks/)).toBeNull();
  const model = screen.getByLabelText("Model") as HTMLInputElement;
  // A saved value the list lacks still shows, unchanged.
  expect(model.value).toBe("typed-own");
  const options = [...(model.list?.options ?? [])].map((o) => o.value);
  expect(options).toEqual(["m1", "m2"]);
});

it("without a list, keeps the fields typed with no suggestions", () => {
  render(
    <RemoteAgentTabs
      agents={agents([])}
      agent={{ ...agent, configBase: { settings: "s1" } } as Agent}
      type={goose}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Identity" }));
  expect((screen.getByLabelText("Model") as HTMLInputElement).list).toBeNull();
  expect(screen.getByText(/server's default/)).toBeTruthy();
});

it("narrows models to the provider and efforts to the model", () => {
  expect(suggestions(listed, { provider: "p1", model: "m1" })).toEqual({
    provider: [
      ["p1", "p1"],
      ["p2", "p2"],
    ],
    model: [["m1", "Model one"]],
    effort: [
      ["low", "low"],
      ["high", "high"],
    ],
  });
  expect(suggestions(listed, { model: "m2" }).effort).toEqual([]);
  expect(suggestions(undefined, {})).toEqual({});
});

it("opens on Identity: harness, its settings, then instructions, in one Save", async () => {
  const service = agents([]);
  render(
    <RemoteAgentTabs
      agents={service}
      agent={
        {
          ...agent,
          config: { instructions: "old", model: "m1" },
          configBase: { instructions: "head1", settings: "s1" },
        } as Agent
      }
      type={{ title: "goose", ...(goose as object) } as never}
    />,
  );
  expect(screen.getByText("Harness")).toBeTruthy();
  expect(screen.getByText("goose")).toBeTruthy();
  expect(screen.getAllByText("Thinking").length).toBeGreaterThan(0);
  expect(screen.queryByRole("tab", { name: "Model" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Model"), {
    target: { value: "m2" },
  });
  fireEvent.change(screen.getByLabelText("Instructions"), {
    target: { value: "new" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(service.save).toHaveBeenCalledWith(agent.key, {
      config: { instructions: "new", model: "m2" },
      base: { instructions: "head1", settings: "s1" },
    }),
  );
});

it("locks only the fields whose config hasn't arrived", () => {
  render(
    <RemoteAgentTabs
      agents={agents([])}
      agent={agent}
      type={{ title: "goose", ...(goose as object) } as never}
    />,
  );
  expect((screen.getByLabelText("Model") as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(
    (screen.getByLabelText("Instructions") as HTMLTextAreaElement).disabled,
  ).toBe(false);
});

it("shows Pi only its harness and instructions", () => {
  render(
    <RemoteAgentTabs
      agents={agents([])}
      agent={agent}
      type={{ title: "Pi" } as never}
    />,
  );
  expect(screen.getByText("Pi")).toBeTruthy();
  expect(screen.queryByLabelText("Model")).toBeNull();
  expect(screen.getByLabelText("Instructions")).toBeTruthy();
});
