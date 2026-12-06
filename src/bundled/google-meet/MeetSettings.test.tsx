// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => true,
}));
const { MeetSettings } = await import("./MeetSettings");

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

it("offers Cancel for a sign-in started elsewhere, and cancels it", async () => {
  let connecting = true;
  invoke.mockImplementation(async (command: string) => {
    if (command === "google_meet_status")
      return { connected: false, connecting };
    if (command === "google_meet_connect_cancel") {
      connecting = false;
      return undefined;
    }
    throw new Error(`unexpected ${command}`);
  });
  const view = render(<MeetSettings />);
  fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
  await view.findByRole("button", { name: "Connect Google account" });
  expect(invoke).toHaveBeenCalledWith("google_meet_connect_cancel");
});
