// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  Agent,
  Agents,
  RegisteredAgentType,
} from "../../features/agents/service";
import { RobotIcon } from "../../shared/design-system/icons";
import { awaitingRestart } from "./agent-env";
import { useAgentSettingsHost } from "./AgentSettingsHost";

const native = vi.hoisted(() => ({
  tauri: false,
  calls: [] as { command: string; args: unknown }[],
  invoke: (async () => null) as (
    command: string,
    args?: unknown,
  ) => Promise<unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => native.tauri,
  invoke: (command: string, args?: unknown) => {
    native.calls.push({ command, args });
    return native.invoke(command, args);
  },
}));

afterEach(() => {
  cleanup();
  awaitingRestart.clear();
  native.tauri = false;
  native.calls.length = 0;
  native.invoke = async () => null;
});

function fixture({
  hosted = true,
  anotherLocal = true,
  place = "here",
  remoteSource = false,
  registered = true,
} = {}) {
  const agent = {
    key: "a".repeat(64),
    pubkey: "a".repeat(64),
    name: "Ada",
    place,
    type: remoteSource ? "hosted/builderlab" : "local/echo",
    config: {},
  } as Agent;
  const local = {
    key: "local/echo",
    pluginId: "local",
    revision: "1",
    id: "echo",
    title: "Echo",
    defaults: () => ({ config: {} }),
  } satisfies RegisteredAgentType;
  const remote = {
    ...local,
    key: "hosted/builderlab",
    pluginId: "hosted",
    id: "builderlab",
    title: "Builderlab",
    icon: RobotIcon,
    remote: {
      provision: vi.fn(),
      activate: vi.fn(),
      profile: vi.fn(),
      remove: vi.fn(),
    },
  } satisfies RegisteredAgentType;
  const next = { ...local, key: "local/next", id: "next", title: "Next" };
  const types = [
    local,
    ...(hosted ? [remote] : []),
    ...(anotherLocal ? [next] : []),
    ...(remoteSource
      ? [{ ...next, key: "local/third", id: "third", title: "Third" }]
      : []),
  ];
  const previewRetype = vi.fn<Agents["previewRetype"]>(() => ({
    config: {},
    moved: [],
    dropped: [],
    settings: [],
  }));
  const retype = vi.fn();
  const agents = { previewRetype, retype } as unknown as Agents;
  function Host() {
    const host = useAgentSettingsHost({
      agents,
      agent,
      type: registered ? (remoteSource ? remote : local) : undefined,
      types,
    });
    return (
      <>
        {host.settingsHost.typeControl?.(false)}
        <output aria-label="Selected harness">{host.agent.type}</output>
        <output aria-label="Pending change">
          {String(Boolean(host.settingsHost.pendingSave))}
        </output>
      </>
    );
  }
  render(<Host />);
  return { previewRetype, retype, remote };
}

it.each([false, true])(
  "explains hosted choices without staging a migration (another local %s)",
  async (anotherLocal) => {
    const user = userEvent.setup();
    const { previewRetype, retype, remote } = fixture({ anotherLocal });
    await user.click(
      screen.getByRole("button", { name: "Change harness from Echo" }),
    );
    const hosted = await screen.findByRole("menuitemradio", {
      name: "Builderlab",
    });
    expect(screen.getAllByRole("group", { name: /^(Remote|Local)$/ })).toEqual([
      screen.getByRole("group", { name: "Remote" }),
      screen.getByRole("group", { name: "Local" }),
    ]);
    expect(screen.getByRole("group", { name: "Remote" })).toContainElement(
      hosted,
    );
    expect(
      within(screen.getByRole("group", { name: "Local" })).getByRole(
        "menuitemradio",
        { name: "Echo" },
      ),
    ).toBeChecked();
    expect(hosted).toHaveAttribute("aria-disabled", "true");
    expect(hosted).not.toBeChecked();
    expect(hosted.querySelector("svg")).not.toBeNull();
    await user.hover(hosted);
    const help = await screen.findByRole("dialog", {
      name: "Harness availability",
    });
    expect(help).toHaveTextContent(
      "This agent runs on your device. You can’t switch it to Builderlab yet. To run hosted, create a new Builderlab agent.",
    );
    await user.hover(help);
    expect(screen.getByRole("menu")).toBeVisible();
    expect(help).toBeVisible();
    await user.hover(hosted);
    await user.unhover(hosted);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Harness availability" }),
      ).toBeNull(),
    );
    await user.hover(hosted);
    await user.click(hosted);
    expect(screen.getByRole("menu")).toBeVisible();
    expect(screen.getByLabelText("Selected harness")).toHaveTextContent(
      "local/echo",
    );
    expect(screen.getByLabelText("Pending change")).toHaveTextContent("false");
    expect(previewRetype).not.toHaveBeenCalled();
    expect(retype).not.toHaveBeenCalled();
    expect(remote.remote.provision).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Harness availability" }),
      ).toBeNull(),
    );
    await user.keyboard("{Home}{Enter}");
    expect(hosted).toHaveFocus();
    expect(
      await screen.findByRole("dialog", { name: "Harness availability" }),
    ).toBeVisible();
    expect(hosted).toHaveAccessibleDescription(/runs on your device/);
    await user.keyboard("{ArrowDown}");
    expect(
      screen.getByRole("menuitemradio", {
        name: "Echo",
      }),
    ).toHaveFocus();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Harness availability" }),
      ).toBeNull(),
    );
    await user.keyboard("{ArrowUp}{Enter}");
    expect(
      await screen.findByRole("dialog", { name: "Harness availability" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Harness availability" }),
      ).toBeNull(),
    );
    expect(screen.getByRole("menu")).toBeVisible();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("dialog", { name: "Harness availability" }),
    ).toBeVisible();
    expect(previewRetype).not.toHaveBeenCalled();
    expect(retype).not.toHaveBeenCalled();
  },
);

it("keeps the existing local migration flow available", async () => {
  const user = userEvent.setup();
  const { previewRetype, retype } = fixture({ hosted: false });
  await user.click(
    screen.getByRole("button", { name: "Change harness from Echo" }),
  );
  expect(await screen.findByRole("group", { name: "Local" })).toBeVisible();
  expect(
    screen.queryByRole("group", { name: "Remote" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("menuitemradio", { name: "Builderlab" }),
  ).toBeNull();
  await user.click(await screen.findByRole("menuitemradio", { name: "Next" }));
  expect(
    await screen.findByRole("dialog", { name: "Move Ada to Next?" }),
  ).toBeVisible();
  expect(previewRetype).toHaveBeenCalledWith("a".repeat(64), "local/next");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus(),
  );
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByLabelText("Selected harness")).toHaveTextContent(
    "local/next",
  );
  expect(screen.getByLabelText("Pending change")).toHaveTextContent("true");
  expect(retype).not.toHaveBeenCalled();
});

it("omits carried session scope from the migration confirmation", async () => {
  const user = userEvent.setup();
  const { previewRetype } = fixture({ hosted: false });
  previewRetype.mockReturnValue({
    config: {},
    moved: ["sessionScope"],
    dropped: [],
    settings: [],
  });
  await user.click(
    screen.getByRole("button", { name: "Change harness from Echo" }),
  );
  await user.click(await screen.findByRole("menuitemradio", { name: "Next" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Move Ada to Next?" }),
  );
  expect(dialog.queryByRole("term")).not.toBeInTheDocument();
});

it("warns when the migration drops session scope", async () => {
  const user = userEvent.setup();
  const { previewRetype } = fixture({ hosted: false });
  previewRetype.mockReturnValue({
    config: {},
    moved: [],
    dropped: ["sessionScope"],
    settings: [],
  });
  await user.click(
    screen.getByRole("button", { name: "Change harness from Echo" }),
  );
  await user.click(await screen.findByRole("menuitemradio", { name: "Next" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Move Ada to Next?" }),
  );
  expect(dialog.getByRole("term")).toHaveTextContent("Session scope");
  expect(dialog.getByText("Dropped")).toBeVisible();
});

it("does not offer local migration for an agent on another device", () => {
  fixture({ place: "elsewhere" });
  expect(screen.queryByRole("button", { name: /Change harness/ })).toBeNull();
});

it("shows local harnesses as unavailable for a hosted agent and keeps help keyboard accessible", async () => {
  const user = userEvent.setup();
  const { previewRetype, retype } = fixture({
    place: "hosted",
    remoteSource: true,
  });
  const trigger = screen.getByRole("button", {
    name: "Change harness from Builderlab",
  });
  await user.tab();
  expect(trigger).toHaveFocus();
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu");
  await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
  await user.keyboard("{Home}{ArrowDown}");
  const local = await screen.findByRole("menuitemradio", { name: "Echo" });
  await waitFor(() => expect(local).toHaveFocus());
  await user.keyboard("{Enter}");
  expect(local).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("menuitemradio", { name: "Next" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    screen.getByRole("menuitemradio", { name: "Builderlab" }),
  ).toBeChecked();
  const group = screen.getByRole("group", { name: "Unavailable harnesses" });
  const next = screen.getByRole("menuitemradio", { name: "Next" });
  expect(group).toContainElement(local);
  expect(group).toContainElement(next);
  expect(group).toContainElement(
    screen.getByRole("menuitemradio", { name: "Third" }),
  );
  expect(group).toHaveAttribute("tabindex", "-1");
  const copy =
    "This agent runs on Builderlab. You can’t switch it to a local harness yet. To run locally, create a new agent.";
  expect(
    await screen.findByRole("dialog", { name: "Harness availability" }),
  ).toHaveTextContent(copy);
  expect(local).toHaveAccessibleDescription(copy);
  expect(next).toHaveAccessibleDescription(copy);
  const help = screen.getByRole("dialog", { name: "Harness availability" });
  expect(group).toHaveAttribute("aria-controls", help.id);
  expect(group).toHaveAttribute("aria-haspopup", "false");
  expect(group).not.toHaveAttribute("aria-expanded");
  expect(local).not.toHaveAttribute("aria-haspopup", "dialog");
  expect(next).not.toHaveAttribute("aria-haspopup", "dialog");
  await user.keyboard("{ArrowDown}");
  expect(next).toHaveFocus();
  expect(screen.getByRole("dialog", { name: "Harness availability" })).toBe(
    help,
  );
  await user.keyboard("{ArrowUp}");
  await user.keyboard("{Enter}{Space}");
  expect(screen.getByRole("menu")).toBeVisible();
  expect(screen.getByLabelText("Pending change")).toHaveTextContent("false");
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Harness availability" }),
    ).toBeNull(),
  );
  expect(screen.getByRole("menu")).toBeVisible();
  await user.hover(group);
  const hoveredHelp = await screen.findByRole("dialog", {
    name: "Harness availability",
  });
  await user.hover(local);
  await user.hover(next);
  expect(screen.getByRole("dialog", { name: "Harness availability" })).toBe(
    hoveredHelp,
  );
  await user.click(local);
  expect(screen.getByRole("menu")).toBeVisible();
  expect(previewRetype).not.toHaveBeenCalled();
  expect(retype).not.toHaveBeenCalled();
});

it("withholds the harness control for a hosted agent whose type is unregistered", () => {
  const { previewRetype, retype } = fixture({
    place: "hosted",
    remoteSource: true,
    hosted: false,
    registered: false,
  });
  expect(screen.queryByRole("button", { name: /Change harness/ })).toBeNull();
  expect(screen.getByLabelText("Pending change")).toHaveTextContent("false");
  expect(previewRetype).not.toHaveBeenCalled();
  expect(retype).not.toHaveBeenCalled();
});

const agentType = (
  pluginId: string,
  id: string,
  title: string,
  external?: true,
): RegisteredAgentType => ({
  key: `${pluginId}/${id}`,
  pluginId,
  revision: "1",
  id,
  title,
  ...(external ? { external } : {}),
  defaults: () => ({ config: {} }),
});

function renderEnvMigrationHost({
  currentType,
  types,
  protection,
  retype = async () => [],
}: {
  currentType: string;
  types: readonly RegisteredAgentType[];
  protection?: Agent["protection"];
  retype?: Agents["retype"];
}) {
  const pubkey = "b".repeat(64);
  const agent = {
    key: pubkey,
    pubkey,
    name: "Ada",
    place: "here",
    type: currentType,
    ...(protection ? { protection } : {}),
    config: {},
  } as Agent;
  const current = types.find((item) => item.key === currentType);
  const agents = {
    previewRetype: () => ({
      config: {},
      moved: [],
      dropped: [],
      settings: [],
    }),
    retype,
  } as unknown as Agents;
  function Host() {
    const [saveError, setSaveError] = useState("");
    const host = useAgentSettingsHost({
      agents,
      agent,
      type: current,
      types,
    });
    return (
      <>
        {host.settingsHost.typeControl?.(false)}
        {host.settingsHost.pendingSave && (
          <button
            type="button"
            onClick={() => {
              setSaveError("");
              void host.settingsHost
                .pendingSave?.()
                .catch((reason: unknown) => {
                  setSaveError(
                    reason instanceof Error ? reason.message : String(reason),
                  );
                });
            }}
          >
            Save settings
          </button>
        )}
        <output aria-label="Save error">{saveError}</output>
      </>
    );
  }
  render(<Host />);
  return { pubkey };
}

async function openMoveDialog(
  user: ReturnType<typeof userEvent.setup>,
  from: string,
  to: string,
) {
  await user.click(
    screen.getByRole("button", { name: `Change harness from ${from}` }),
  );
  await user.click(await screen.findByRole("menuitemradio", { name: to }));
  return within(
    await screen.findByRole("dialog", { name: `Move Ada to ${to}?` }),
  );
}

it("warns with saved variable names when moving to a different external plugin harness and stays quiet when empty", async () => {
  const user = userEvent.setup();
  const bundled = agentType("buzz.echo", "echo", "Echo");
  const alpha = agentType("example.alpha", "alpha", "Alpha", true);
  const beta = agentType("example.beta", "beta", "Beta", true);

  native.tauri = true;
  native.invoke = async (command) =>
    command === "agent_env_status"
      ? { names: ["CUSTOM_API_KEY", "WORK_TOKEN"] }
      : null;

  const { pubkey } = renderEnvMigrationHost({
    currentType: bundled.key,
    types: [bundled, alpha],
  });
  const firstDialog = await openMoveDialog(user, "Echo", "Alpha");
  expect(await firstDialog.findByText("Cleared")).toBeVisible();
  expect(firstDialog.getByRole("term")).toHaveTextContent(
    "Environment variables",
  );
  expect(firstDialog.getByText("CUSTOM_API_KEY, WORK_TOKEN")).toBeVisible();
  expect(native.calls).toEqual([
    { command: "agent_env_status", args: { agent: pubkey } },
  ]);

  cleanup();
  native.calls.length = 0;
  native.invoke = async (command) =>
    command === "agent_env_status" ? { names: ["ALPHA_KEY"] } : null;

  renderEnvMigrationHost({
    currentType: alpha.key,
    types: [alpha, beta],
  });
  const secondDialog = await openMoveDialog(user, "Alpha", "Beta");
  expect(await secondDialog.findByText("ALPHA_KEY")).toBeVisible();
  expect(secondDialog.getByText("Cleared")).toBeVisible();

  cleanup();
  native.calls.length = 0;
  let resolveEmpty!: (value: unknown) => void;
  native.invoke = () =>
    new Promise((resolve) => {
      resolveEmpty = resolve;
    });

  renderEnvMigrationHost({
    currentType: bundled.key,
    types: [bundled, alpha],
  });
  const emptyDialog = await openMoveDialog(user, "Echo", "Alpha");
  await act(async () => {
    resolveEmpty({ names: [] });
  });
  expect(emptyDialog.queryByRole("term")).toBeNull();
  expect(emptyDialog.queryByText("Cleared")).toBeNull();
});

it("warns conservatively when reading the agent's own variables fails before switching to an external harness", async () => {
  const user = userEvent.setup();
  const bundled = agentType("buzz.echo", "echo", "Echo");
  const alpha = agentType("example.alpha", "alpha", "Alpha", true);

  native.tauri = true;
  native.invoke = async () => {
    throw new Error("Credential store locked");
  };

  renderEnvMigrationHost({
    currentType: bundled.key,
    types: [bundled, alpha],
  });
  const dialog = await openMoveDialog(user, "Echo", "Alpha");
  expect(await dialog.findByText("Cleared")).toBeVisible();
  expect(dialog.getByRole("term")).toHaveTextContent("Environment variables");
  expect(
    dialog.getByText(
      /Any saved environment variables for this agent will be cleared/,
    ),
  ).toBeVisible();
});

it.each([
  [
    "bundled to bundled",
    "buzz.echo/echo",
    "Echo",
    "Other",
    [
      agentType("buzz.echo", "echo", "Echo"),
      agentType("buzz.other", "other", "Other"),
    ],
    undefined,
  ],
  [
    "external to bundled",
    "example.alpha/alpha",
    "Alpha",
    "Echo",
    [
      agentType("example.alpha", "alpha", "Alpha", true),
      agentType("buzz.echo", "echo", "Echo"),
    ],
    undefined,
  ],
  [
    "same external plugin",
    "example.alpha/alpha",
    "Alpha",
    "Alpha Two",
    [
      agentType("example.alpha", "alpha", "Alpha", true),
      agentType("example.alpha", "two", "Alpha Two", true),
    ],
    undefined,
  ],
  [
    "protected bundled to external",
    "buzz.echo/echo",
    "Echo",
    "Alpha",
    [
      agentType("buzz.echo", "echo", "Echo"),
      agentType("example.alpha", "alpha", "Alpha", true),
    ],
    { provider: "example", policy: {} },
  ],
] as const)(
  "does not read or warn about clearing own variables for %s",
  async (_, currentType, currentTitle, targetTitle, types, protection) => {
    const user = userEvent.setup();
    native.tauri = true;
    native.invoke = async () => ({ names: ["SHOULD_STAY"] });

    renderEnvMigrationHost({ currentType, types, protection });
    const dialog = await openMoveDialog(user, currentTitle, targetTitle);
    expect(dialog.queryByRole("term")).toBeNull();
    expect(dialog.queryByText(/SHOULD_STAY/)).toBeNull();
    expect(native.calls).toHaveLength(0);
  },
);

it("clears awaitingRestart only after a harness switch succeeds", async () => {
  const user = userEvent.setup();
  const bundled = agentType("buzz.echo", "echo", "Echo");
  const alpha = agentType("example.alpha", "alpha", "Alpha", true);
  let attempts = 0;

  const { pubkey } = renderEnvMigrationHost({
    currentType: bundled.key,
    types: [bundled, alpha],
    retype: async () => {
      if (attempts++ === 0) throw new Error("Retype failed");
      return [];
    },
  });
  awaitingRestart.add(pubkey);
  const dialog = await openMoveDialog(user, "Echo", "Alpha");
  await user.click(dialog.getByRole("button", { name: "Continue" }));

  await user.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Save error")).toHaveTextContent(
      "Retype failed",
    ),
  );
  expect(awaitingRestart.has(pubkey)).toBe(true);

  await user.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull(),
  );
  expect(awaitingRestart.has(pubkey)).toBe(false);
});
