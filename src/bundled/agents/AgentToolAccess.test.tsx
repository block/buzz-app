// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Agent, Agents } from "../../features/agents/service";
import { AgentToolAccess } from "./AgentToolAccess";

afterEach(cleanup);

const agentWith = (config: Record<string, unknown>) =>
  ({
    key: "a".repeat(64),
    pubkey: "a".repeat(64),
    owner: "f".repeat(64),
    name: "Ada",
    type: "buzz.claude-code/claude-code",
    place: "here",
    relay: "wss://example.com",
    config,
    attention: {},
    skipped: {},
    timers: {},
    attentionEnabled: true,
  }) satisfies Agent;

const agentsWith = (save = vi.fn(async () => {})) =>
  ({ save, subscribe: () => () => {}, tools: () => [] }) as unknown as Agents;

it("defaults to All and saves a chosen role", async () => {
  const user = userEvent.setup();
  const agent = agentWith({ model: "sonnet" });
  const save = vi.fn(async () => {});
  render(<AgentToolAccess agents={agentsWith(save)} agent={agent} />);

  expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
  expect(
    screen
      .getAllByRole("radio")
      .map(
        (radio) =>
          document.getElementById(radio.getAttribute("aria-labelledby") ?? "")
            ?.textContent,
      ),
  ).toEqual(["All", "Builder", "Reviewer"]);
  await user.click(screen.getByRole("radio", { name: "Reviewer" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(save).toHaveBeenCalledExactlyOnceWith(agent.key, {
    config: { model: "sonnet", toolPreset: "reviewer" },
  });
});
