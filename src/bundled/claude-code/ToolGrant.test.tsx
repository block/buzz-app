import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { grantOf } from "./grant";
import { type Config, DEFAULT_CONFIG } from "./runtime";
import { ToolGrant } from "./ToolGrant";

afterEach(cleanup);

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
