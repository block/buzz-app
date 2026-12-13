// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionButton, type RunAction } from "./ActionButton";
import type { ActionFailure } from "./user-actions";

afterEach(cleanup);

const button = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Acknowledge" });
const status = () => screen.getByRole("status").textContent;

it("runs once, shows progress, and stays applied", async () => {
  let finish!: () => void;
  const pending = new Promise<undefined>((resolve) => {
    finish = () => resolve(undefined);
  });
  const run = vi.fn<RunAction>(() => pending);
  render(<ActionButton label="Acknowledge" run={run} />);
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(button());
  fireEvent.click(button());
  expect(run).toHaveBeenCalledTimes(1);
  expect(button().disabled).toBe(true);
  expect(status()).toBe("Applying action…");
  await act(async () => finish());
  expect(status()).toBe("Action applied.");
  expect(button().disabled).toBe(true);
});

it("does nothing when the click is refused, and retries after a failure", async () => {
  const connectionUrl = "https://identity.example.org/connections";
  const failure: ActionFailure = {
    message: "Connect your provider account and try again.",
    connectionUrl,
  };
  const run = vi
    .fn<RunAction>()
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(Promise.resolve(failure))
    .mockReturnValueOnce(Promise.resolve(undefined));
  render(<ActionButton label="Acknowledge" run={run} />);
  fireEvent.click(button());
  expect(status()).toBe("");
  await act(async () => fireEvent.click(button()));
  expect(status()).toBe(failure.message);
  expect(screen.getByRole("link").getAttribute("href")).toBe(connectionUrl);
  expect(button().disabled).toBe(false);
  await act(async () => fireEvent.click(button()));
  expect(run).toHaveBeenCalledTimes(3);
  expect(status()).toBe("Action applied.");
  expect(screen.queryByRole("link")).toBeNull();
});

it("offers a retry when the request itself fails", async () => {
  const run = vi.fn<RunAction>(() => Promise.reject(new Error("offline")));
  render(<ActionButton label="Acknowledge" run={run} />);
  await act(async () => fireEvent.click(button()));
  expect(status()).toBe("Couldn't reach the sign-in server. Try again.");
  expect(button().disabled).toBe(false);
});

it("is unavailable without a way to run", () => {
  render(<ActionButton label="Acknowledge" />);
  expect(button().disabled).toBe(true);
  expect(status()).toBe("Needs Buzz desktop.");
});
