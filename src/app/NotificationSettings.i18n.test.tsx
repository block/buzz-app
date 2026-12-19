// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { Context } from "@deepseek-ai/cordis";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { provideNavigation } from "../features/navigation/service";
import type { NotificationPermissionState } from "../features/notifications/platform";
import { NotificationsService } from "../features/notifications/service";
import { i18n } from "../features/localization/service";
import { PluginRuntime } from "../plugins/runtime";
import { ToastProvider } from "../shared/design-system/ui/Toast";
import { NotificationSettings } from "./NotificationSettings";

const contexts: Context[] = [];
afterEach(async () => {
  cleanup();
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllEnvs();
});

it("renders the complete notifications surface in Russian (ru-RU)", async () => {
  const ctx = new Context();
  contexts.push(ctx);
  const runtime = new PluginRuntime(ctx, async () => ({ apply() {} }));
  ctx.effect(() => () => runtime.dispose());
  const platform = {
    label: "Browser",
    permission: vi.fn(
      async (): Promise<NotificationPermissionState> => "default",
    ),
    requestPermission: vi.fn(
      async (): Promise<NotificationPermissionState> => "default",
    ),
    show: vi.fn(async () => {}),
    dispose() {},
  };
  const service = new NotificationsService(
    ctx,
    provideNavigation(ctx).navigation,
    platform,
  );
  service.selectViewer("a".repeat(64));
  service.updatePreferences({
    enabled: true,
    sound: true,
    notifyWhileViewing: true,
  });
  i18n.activate("ru-RU");
  try {
    render(<NotificationSettings notifications={service} />, {
      wrapper: ToastProvider,
    });
    expect(
      screen.getByRole("heading", { name: "Уведомления" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Типы уведомлений")).toBeInTheDocument();
    for (const name of [
      "Личные сообщения",
      "Упоминания",
      "Ответы в ветках",
      "Завершение работы агента",
    ])
      expect(screen.getByRole("switch", { name })).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Уведомления на рабочем столе" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Уведомлять в открытой беседе" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Звук" })).toBeInTheDocument();
    expect(screen.getByText("Способы уведомления")).toBeInTheDocument();
    expect(
      screen.getByText("Разрешите уведомления, чтобы получать оповещения."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Разрешить уведомления" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Проверить разрешение" }),
    ).toBeInTheDocument();
  } finally {
    i18n.activate("en-US");
  }
});
