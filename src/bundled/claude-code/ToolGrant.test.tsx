import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { grantOf } from "./grant";
import { type Config, DEFAULT_CONFIG } from "./runtime";
import { ToolGrant } from "./ToolGrant";

beforeEach(() => {
  vi.stubEnv("VITE_BUZZ_GRANTED_TOOLS", "1");
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it("holds an agent to granted tools with nothing granted, until its owner turns each on", async () => {
  let saved: Config = DEFAULT_CONFIG;
  function Form() {
    const [value, setValue] = useState(saved);
    saved = value;
    return <ToolGrant value={value} onChange={setValue} />;
  }
  render(<Form />);
  const user = userEvent.setup();
  expect(grantOf(saved)).toBeUndefined();
  await user.click(screen.getByRole("switch", { name: "Only granted tools" }));
  expect(grantOf(saved)).toEqual([]);
  await user.click(screen.getByRole("switch", { name: "Read files" }));
  await user.click(screen.getByRole("switch", { name: "Use the web" }));
  expect(grantOf(saved)).toEqual(["read", "web"]);
  await user.click(screen.getByRole("switch", { name: "Read files" }));
  expect(grantOf(saved)).toEqual(["web"]);
  await user.click(screen.getByRole("switch", { name: "Only granted tools" }));
  expect(grantOf(saved)).toBeUndefined();
  expect(saved).toEqual(DEFAULT_CONFIG);
});

it("lets an owner only turn it off for an agent on an execution target", async () => {
  let saved: Config = { ...DEFAULT_CONFIG, tools: "read" };
  function Form() {
    const [value, setValue] = useState(saved);
    saved = value;
    return <ToolGrant value={value} remote onChange={setValue} />;
  }
  render(<Form />);
  const all = screen.getByRole("switch", { name: "Only granted tools" });
  expect(all.getAttribute("aria-checked")).toBe("true");
  await userEvent.setup().click(all);
  expect(grantOf(saved)).toBeUndefined();
  expect(all.getAttribute("aria-disabled")).toBe("true");
});

it("doesn't offer the setting in a build that can't yet save it for Stable, and still lets a saved grant be turned off", async () => {
  vi.unstubAllEnvs();
  let saved: Config = DEFAULT_CONFIG;
  function Form({ initial }: { initial: Config }) {
    const [value, setValue] = useState(initial);
    saved = value;
    return <ToolGrant value={value} onChange={setValue} />;
  }
  const none = render(<Form initial={DEFAULT_CONFIG} />);
  expect(screen.queryByRole("switch")).toBeNull();
  none.unmount();
  render(<Form initial={{ ...DEFAULT_CONFIG, tools: "read" }} />);
  const user = userEvent.setup();
  const web = screen.getByRole("switch", { name: "Use the web" });
  expect(web.getAttribute("aria-disabled")).toBe("true");
  await user.click(web);
  expect(grantOf(saved)).toEqual(["read"]);
  await user.click(screen.getByRole("switch", { name: "Only granted tools" }));
  expect(grantOf(saved)).toBeUndefined();
  expect(screen.queryByRole("switch")).toBeNull();
});
