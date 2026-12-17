// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { setClockPreference } from "../../shared/clock-preference";
import { ProfileInfoBento } from "./ProfileInfoBento";
it("shows shared time using the reader's clock and details preferences", () => {
  vi.useFakeTimers({ now: new Date("2026-01-15T15:41:30Z") });
  try {
    setClockPreference({ hourCycle: "h23", localTimeDetails: false });
    render(
      <ProfileInfoBento
        username="alice"
        about="About me"
        timeZone="Pacific/Kiritimati"
      />,
    );
    expect(
      screen.getByRole("button", { name: "Copy username" }),
    ).toHaveAccessibleDescription("alice");
    expect(screen.getByText(/05:41/)).toBeVisible();
    expect(screen.queryByText(/Kiritimati|ahead|behind/)).toBeNull();
    act(() => setClockPreference({ hourCycle: "h12", localTimeDetails: true }));
    expect(screen.getByText(/5:41.*AM/)).toBeVisible();
    expect(screen.getByText("Pacific/Kiritimati")).toBeVisible();
    expect(screen.getByText(/ahead/)).toBeVisible();
  } finally {
    cleanup();
    setClockPreference({ hourCycle: "system", localTimeDetails: true });
    vi.useRealTimers();
  }
});
