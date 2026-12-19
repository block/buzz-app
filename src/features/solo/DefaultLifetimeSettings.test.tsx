// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { i18n } from "../localization/service";
import { DefaultLifetimeSettings } from "./DefaultLifetimeSettings";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows the device save refusal in the active locale", async () => {
  const originalLocale = i18n.locale;
  const setItem = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("Device capacity is full");
    });
  try {
    act(() => {
      i18n.activate("en-US");
    });
    const user = userEvent.setup();
    render(<DefaultLifetimeSettings scope="test" />);
    await user.click(screen.getByRole("combobox", { name: "New Solo chats" }));
    await user.click(
      await screen.findByRole("option", { name: /^Temporary, 1 day\b/ }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Couldn’t save this on this device. Try again.",
    );
    expect(setItem).toHaveBeenCalledOnce();
    act(() => {
      i18n.activate("ru-RU");
    });
    expect(alert).toHaveTextContent(
      "Не удалось сохранить настройку на этом устройстве. Повторите попытку.",
    );
    expect(setItem).toHaveBeenCalledOnce();
  } finally {
    act(() => {
      i18n.activate(originalLocale);
    });
  }
});
