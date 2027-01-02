// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Agent, Agents } from "../../features/agents/types";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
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
    expect(service.save).toHaveBeenCalledWith(
      agent.key,
      {
        config: { instructions: "new" },
        base: { instructions: "head1" },
      },
      expect.any(Function),
    ),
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
  expect(service.save).toHaveBeenLastCalledWith(
    agent.key,
    {
      config: { instructions: "two" },
      base: { instructions: "head2" },
    },
    expect.any(Function),
  );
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
  title: "goose",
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
const synced = (config: object, configBase: object = { settings: "s1" }) =>
  ({ ...agent, config, configBase }) as Agent;

it("offers the server's providers and thinking as local dropdowns", async () => {
  const service = {
    ...agents([]),
    agentModels: vi.fn(async () => listed),
  } as unknown as Agents;
  render(
    <RemoteAgentTabs
      agents={service}
      agent={synced({ provider: "p1", model: "m1", effort: "kept" })}
      type={goose}
    />,
  );
  await screen.findByText(/models its server last reported/);
  expect(screen.queryByText(/checks/)).toBeNull();
  // Lists, not text boxes, once the server reported choices.
  expect(screen.queryByRole("textbox", { name: "Provider" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Thinking" })).toBeNull();
  // A saved value the list lacks still shows.
  expect(screen.getAllByText("kept").length).toBeGreaterThan(0);
});

it("without a list, keeps provider and thinking typed", () => {
  render(
    <RemoteAgentTabs agents={agents([])} agent={synced({})} type={goose} />,
  );
  expect(screen.getByRole("textbox", { name: "Provider" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Thinking" })).toBeTruthy();
  expect(screen.getByText(/server's default/)).toBeTruthy();
});

it("reads the list again once the config arrives", async () => {
  const agentModels = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue(listed);
  const service = { ...agents([]), agentModels } as unknown as Agents;
  const { rerender } = render(
    <RemoteAgentTabs agents={service} agent={agent} type={goose} />,
  );
  await vi.waitFor(() => expect(agentModels).toHaveBeenCalledTimes(1));
  rerender(
    <RemoteAgentTabs agents={service} agent={synced({})} type={goose} />,
  );
  await screen.findByText(/models its server last reported/);
});

it("narrows models to the provider and efforts to the model", () => {
  expect(suggestions(listed, { provider: "p1", model: "m1" })).toEqual({
    provider: [
      { id: "p1", label: "p1" },
      { id: "p2", label: "p2" },
    ],
    model: [{ id: "m1", label: "Model one" }],
    effort: [
      { id: "low", label: "low" },
      { id: "high", label: "high" },
    ],
  });
  expect(suggestions(listed, { model: "m2" }).effort).toEqual([]);
  expect(suggestions(undefined, {}).model).toEqual([]);
});

it("saves only the edited sides, each on the head it opened", async () => {
  const service = agents([]);
  render(
    <RemoteAgentTabs
      agents={service}
      agent={synced(
        { instructions: "old", provider: "p1" },
        { instructions: "head1", settings: "s1" },
      )}
      type={goose}
    />,
  );
  expect(screen.getByText("Harness")).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Model" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Instructions"), {
    target: { value: "new" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(service.save).toHaveBeenCalledWith(
      agent.key,
      {
        config: { instructions: "new", provider: "p1" },
        base: { instructions: "head1" },
      },
      expect.any(Function),
    ),
  );
});

it("retries only the side that failed after the other saved", async () => {
  const save = vi
    .fn()
    .mockImplementationOnce(async (_key, _change, saved) => {
      saved("settings", "s2");
      throw new Error("Instructions refused");
    })
    .mockResolvedValue(undefined);
  const service = { ...agents([]), save } as unknown as Agents;
  const opened = synced(
    { instructions: "old", provider: "p1" },
    { instructions: "head1", settings: "s1" },
  );
  const { rerender } = render(
    <RemoteAgentTabs agents={service} agent={opened} type={goose} />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Provider" }), {
    target: { value: "p2" },
  });
  fireEvent.change(screen.getByLabelText("Instructions"), {
    target: { value: "new" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Instructions refused");
  expect(save.mock.calls[0]?.[1].base).toEqual({
    settings: "s1",
    instructions: "head1",
  });
  // The settings save arrives; the instructions edit is still pending.
  rerender(
    <RemoteAgentTabs
      agents={service}
      agent={synced(
        { instructions: "old", provider: "p2" },
        { instructions: "head1", settings: "s2" },
      )}
      type={goose}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1]?.[1]).toEqual({
    config: { instructions: "new", provider: "p2" },
    base: { instructions: "head1" },
  });
});

it("keeps showing settings that arrive after an instructions edit", () => {
  const { rerender } = render(
    <RemoteAgentTabs
      agents={agents([])}
      agent={synced({ instructions: "old" }, { instructions: "head1" })}
      type={goose}
    />,
  );
  const provider = () =>
    screen.getByRole("textbox", { name: "Provider" }) as HTMLInputElement;
  expect(provider().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Instructions"), {
    target: { value: "new" },
  });
  rerender(
    <RemoteAgentTabs
      agents={agents([])}
      agent={synced(
        { instructions: "old", provider: "p1" },
        { instructions: "head1", settings: "s1" },
      )}
      type={goose}
    />,
  );
  expect(provider().value).toBe("p1");
  expect(provider().disabled).toBe(false);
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
  expect(screen.queryByText("Model")).toBeNull();
  expect(screen.getByLabelText("Instructions")).toBeTruthy();
});

it("offers goose no models until a provider is chosen", () => {
  const shared = {
    ...listed,
    models: [
      { id: "same", label: "One", provider: "p1" },
      { id: "same", label: "Two", provider: "p2" },
    ],
  };
  expect(suggestions(shared, {}).model).toEqual([]);
  expect(suggestions(shared, { provider: "p2" }).model).toEqual([
    { id: "same", label: "Two" },
  ]);
  // Codex and Claude Code rows name no provider.
  expect(
    suggestions({ ...listed, models: [{ id: "c1", label: "C" }] }, {}).model,
  ).toEqual([{ id: "c1", label: "C" }]);
});

it("clears the thinking level and model when the provider changes", async () => {
  const service = {
    ...agents([]),
    agentModels: vi.fn(async () => listed),
  } as unknown as Agents;
  render(
    <RemoteAgentTabs
      agents={service}
      agent={synced({ provider: "p1", model: "m1", effort: "high" })}
      type={goose}
    />,
  );
  const user = userEvent.setup();
  await screen.findByText(/models its server last reported/);
  await user.click(screen.getByRole("combobox", { name: "Provider" }));
  await user.click(await screen.findByRole("option", { name: "p2" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(service.save).toHaveBeenCalledWith(
      agent.key,
      expect.objectContaining({
        config: expect.objectContaining({ provider: "p2" }),
      }),
      expect.any(Function),
    ),
  );
  const [, change] = (service.save as ReturnType<typeof vi.fn>).mock
    .calls[0] as [string, { config: Record<string, unknown> }];
  expect(change.config.model).toBeUndefined();
  expect(change.config.effort).toBeUndefined();
});

it("types a provider the list lacks, resetting its model", async () => {
  const user = userEvent.setup();
  const service = {
    ...agents([]),
    agentModels: vi.fn(async () => listed),
  } as unknown as Agents;
  render(
    <RemoteAgentTabs
      agents={service}
      agent={synced({ provider: "p1", model: "m1", effort: "high" })}
      type={goose}
    />,
  );
  await screen.findByText(/models its server last reported/);
  await user.click(screen.getByRole("combobox", { name: "Provider" }));
  await user.click(await screen.findByRole("option", { name: "Custom…" }));
  const typed = screen.getByRole("textbox", { name: "Provider" });
  await user.clear(typed);
  await user.type(typed, "p9");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(service.save).toHaveBeenCalled());
  const [, change] = (service.save as ReturnType<typeof vi.fn>).mock
    .calls[0] as [string, { config: Record<string, unknown> }];
  expect(change.config).toMatchObject({ provider: "p9" });
  expect(change.config.model).toBeUndefined();
  expect(change.config.effort).toBeUndefined();
});

it("types a thinking level the model doesn't list, and keeps it on Save", async () => {
  const user = userEvent.setup();
  const service = {
    ...agents([]),
    agentModels: vi.fn(async () => listed),
  } as unknown as Agents;
  render(
    <RemoteAgentTabs
      agents={service}
      agent={synced({ provider: "p1", model: "m1", effort: "low" })}
      type={goose}
    />,
  );
  await screen.findByText(/models its server last reported/);
  await user.click(screen.getByRole("combobox", { name: "Thinking" }));
  await user.click(await screen.findByRole("option", { name: "Custom…" }));
  // Typed straight away, without clicking the box first.
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Thinking" }),
  );
  await user.keyboard("{Backspace>3/}max");
  // Save right after typing: the box's blur and the submit land together.
  await user.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(service.save).toHaveBeenCalled());
  const [, change] = (service.save as ReturnType<typeof vi.fn>).mock
    .calls[0] as [string, { config: Record<string, unknown> }];
  expect(change.config).toMatchObject({
    provider: "p1",
    model: "m1",
    effort: "max",
  });
});

it("goes back to the list once a typed value is done", async () => {
  const user = userEvent.setup();
  const service = {
    ...agents([]),
    agentModels: vi.fn(async () => listed),
  } as unknown as Agents;
  render(
    <RemoteAgentTabs
      agents={service}
      agent={synced({ provider: "p1", model: "m1", effort: "low" })}
      type={goose}
    />,
  );
  await screen.findByText(/models its server last reported/);
  const pick = async () => {
    await user.click(screen.getByRole("combobox", { name: "Thinking" }));
    await user.click(await screen.findByRole("option", { name: "Custom…" }));
  };
  await pick();
  await user.keyboard("{Backspace>3/}max");
  await user.tab();
  expect(
    screen.getByRole("combobox", { name: "Thinking" }).textContent,
  ).toContain("max");
  await pick();
  await user.keyboard("{Backspace>3/}");
  await user.tab();
  expect(
    screen.getByRole("combobox", { name: "Thinking" }).textContent,
  ).toContain("Server default");
});

it("clears the thinking level when the model changes", async () => {
  const user = userEvent.setup();
  const service = {
    ...agents([]),
    agentModels: vi.fn(async () => ({
      ...listed,
      models: [
        ...listed.models,
        { id: "m3", label: "Model three", provider: "p1" },
      ],
    })),
  } as unknown as Agents;
  render(
    <RemoteAgentTabs
      agents={service}
      agent={synced({ provider: "p1", model: "m1", effort: "high" })}
      type={goose}
    />,
  );
  await screen.findByText(/models its server last reported/);
  await user.click(screen.getByRole("combobox", { name: "Model" }));
  await user.click(await screen.findByRole("option", { name: /Model three/ }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(service.save).toHaveBeenCalled());
  const [, change] = (service.save as ReturnType<typeof vi.fn>).mock
    .calls[0] as [string, { config: Record<string, unknown> }];
  expect(change.config).toMatchObject({ provider: "p1", model: "m3" });
  expect(change.config.effort).toBeUndefined();
});
