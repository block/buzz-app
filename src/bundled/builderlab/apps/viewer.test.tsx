// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createElement, type ComponentType } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { BrowserViewProps } from "../../../features/browser/api";
import type {
  PanelOpenRequest,
  PanelProps,
} from "../../../features/panels/service";
import type { AddedTool } from "../../../buzz-mcp/session-tools";
import type { BuzzClient } from "../../../buzz-mcp/client";
import { applyApps } from "./index";
import { deferred, createTestSession } from "../test-helpers";
import type { Credential } from "../session";
import { BuilderlabSettings } from "../BuilderlabSettings";
import { MessageLink } from "../../../features/conversation/MessageLink";
import { ToastProvider } from "../../../shared/design-system/ui/Toast";

const APP = "https://counter--workspace.apps.example/report/42";
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function setup(loginAvailable = true, openSignIn?: () => void) {
  vi.stubEnv("VITE_BUZZ_BUILDERLAB_URL", "https://login.example");
  vi.stubEnv("VITE_BUZZ_BUILDERLAB_APPS_DOMAIN", "apps.example");
  vi.stubEnv(
    "VITE_BUZZ_BUILDERLAB_APPS_CONTROL_PLANE",
    "https://control.example",
  );
  const acquire = vi.fn(async () => ({
    revision: "first-private-token",
    account: {
      subject: "first",
      email: "first@example.com",
      canUseRemoteAgents: false,
      canUseBuilderlabDecisions: false,
      canUseHostedTranscription: false,
    },
  }));
  const revoke = vi.fn();
  const session = createTestSession(acquire, revoke);
  const viewed = vi.fn((_props: BrowserViewProps) =>
    createElement("div", { "aria-label": "App website" }),
  );
  const register = vi.fn();
  const tools = new Map<string, AddedTool>();
  const ctx = {
    browser: { available: true, View: viewed },
    panels: {
      register,
      requestOpen: ({ target }: PanelOpenRequest) => panel.matches(target),
    },
    agents: { addTool: (tool: AddedTool) => tools.set(tool.name, tool) },
    host: {},
  };
  applyApps(ctx as never, session, loginAvailable, undefined, openSignIn);
  const panel = register.mock.calls[0]?.[0] as {
    matches(target: string): boolean;
    component: ComponentType<PanelProps>;
  };
  const openApp = () => {
    const tool = tools.get("apps_open");
    if (!tool) throw new Error("apps_open was not registered");
    return tool.call({} as BuzzClient, { channel: "channel" }, { url: APP });
  };
  return { session, acquire, revoke, viewed, panel, openApp };
}

it("lets Builderlab links open externally immediately and remembers the choice", async () => {
  const { session, panel, openApp } = setup();
  const settings = (
    <BuilderlabSettings
      active={() => true}
      account={null}
      communities={() => null}
      agents={null}
    />
  );
  const user = userEvent.setup();
  const view = render(settings);
  render(
    <ToastProvider>
      <MessageLink
        url={APP}
        registry={undefined}
        onOpenLink={(url) => panel.matches(url)}
      />
    </ToastProvider>,
  );
  const link = screen.getByRole("link");
  const toggle = screen.getByRole("switch", {
    name: "Open Builderlab apps in Buzz",
  });
  expect(toggle).toBeChecked();
  expect(fireEvent.click(link)).toBe(false);
  await user.click(toggle);
  expect(toggle).not.toBeChecked();
  expect(fireEvent.click(link)).toBe(true);
  expect(link).toHaveAttribute("href", APP);
  expect(link).toHaveAttribute("target", "_blank");
  await expect(openApp()).resolves.toBe(
    "Not opened in Buzz. Post the URL so your owner can open it.",
  );
  view.unmount();
  render(settings);
  const restored = screen.getByRole("switch");
  expect(restored).not.toBeChecked();
  expect(fireEvent.click(link)).toBe(true);
  restored.focus();
  await user.keyboard(" ");
  expect(restored).toBeChecked();
  expect(fireEvent.click(link)).toBe(false);
  await expect(openApp()).resolves.toBe("Opened beside the conversation.");
  session.dispose();
});

it("keeps app link routing unchanged if the preference cannot be saved, then allows retry", async () => {
  const { session, panel } = setup();
  render(
    <BuilderlabSettings
      active={() => true}
      account={null}
      communities={() => null}
      agents={null}
    />,
  );
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
  await userEvent.click(screen.getByRole("switch"));
  expect(screen.getByRole("switch")).toBeChecked();
  expect(panel.matches(APP)).toBe(true);
  expect(screen.getByRole("alert")).toBeVisible();
  write.mockRestore();
  await userEvent.click(screen.getByRole("switch"));
  expect(screen.getByRole("switch")).not.toBeChecked();
  expect(panel.matches(APP)).toBe(false);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  session.dispose();
});

it("app links and apps_open use the Settings account and replace its guest lifetime on account change", async () => {
  const { session, acquire, revoke, viewed, panel } = setup();
  await session.signIn();
  expect(panel.matches(APP)).toBe(true);
  render(createElement(panel.component, { target: APP } as PanelProps));
  expect(screen.getByLabelText("App website")).toBeInTheDocument();
  const first = viewed.mock.lastCall?.[0].builderlab;
  expect(first).toMatchObject({ federated: "first-private-token" });
  expect(viewed.mock.lastCall?.[0].url).toBe(APP);
  act(() => session.signOut());
  expect(first?.signal.aborted).toBe(true);
  expect(screen.queryByLabelText("App website")).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Sign in with Builderlab" }),
  ).toBeInTheDocument();
  acquire.mockResolvedValueOnce({
    revision: "second-private-token",
    account: {
      subject: "second",
      email: "second@example.com",
      canUseRemoteAgents: false,
      canUseBuilderlabDecisions: false,
      canUseHostedTranscription: false,
    },
  });
  await act(() => session.signIn());
  expect(viewed.mock.lastCall?.[0].builderlab).toMatchObject({
    federated: "second-private-token",
  });
  expect(viewed.mock.lastCall?.[0].builderlab?.storage).not.toBe(
    first?.storage,
  );
  expect(revoke).toHaveBeenCalledTimes(1);
  session.dispose();
});

it("restores only app destinations in the configured tenant", async () => {
  const { session, viewed, panel } = setup();
  await session.signIn();
  render(createElement(panel.component, { target: APP } as PanelProps));
  const canResume = viewed.mock.lastCall?.[0].canResumeUrl;
  expect(
    canResume?.("https://second--workspace.apps.example/report?q=1#part"),
  ).toBe(true);
  for (const destination of [
    "https://login.apps.example/api/goose/v1/auth/hosted-site/handoff?code=one-use",
    "https://login.example/hosted-apps/consent?ticket=one-use",
    "https://second.apps.other.example/report",
    "https://nested.second.apps.example/report",
    "https://second.apps.example:8443/report",
    "http://second.apps.example/report",
    "https://user@second.apps.example/report",
  ])
    expect(canResume?.(destination)).toBe(false);
  session.dispose();
});

it("closing an observing app panel does not cancel Settings' pending login", async () => {
  const { session, acquire, viewed, panel } = setup();
  const held = deferred<Credential>();
  acquire.mockImplementationOnce(() => held.promise);
  const first = render(
    createElement(panel.component, { target: APP } as PanelProps),
  );
  const second = render(
    createElement(panel.component, { target: APP } as PanelProps),
  );
  let login!: Promise<void>;
  act(() => {
    login = session.signIn();
  });
  expect(session.snapshot().status).toBe("pending");
  first.unmount();
  expect(session.snapshot().status).toBe("pending");
  await act(async () => {
    held.resolve({
      revision: "private",
      account: {
        subject: "owner",
        email: "",
        canUseRemoteAgents: false,
        canUseBuilderlabDecisions: false,
        canUseHostedTranscription: false,
      },
    });
    await login;
  });
  expect(viewed.mock.lastCall?.[0].builderlab).toMatchObject({
    federated: "private",
  });
  second.unmount();
  session.dispose();
});

it("an app from a different tenant keeps browser login without the Settings credential", async () => {
  const { session, viewed, panel } = setup();
  await session.signIn();
  render(
    createElement(panel.component, {
      target: "https://counter.apps.other.example/",
    } as PanelProps),
  );
  expect(screen.getByLabelText("App website")).toBeInTheDocument();
  expect(viewed.mock.lastCall?.[0]).toMatchObject({
    url: "https://counter.apps.other.example/",
    storage: "builderlab-apps",
  });
  expect(viewed.mock.lastCall?.[0].builderlab).toBeUndefined();
  session.dispose();
});

it("an unconfigured native exchange keeps the account-isolated browser-login path", async () => {
  const { session, viewed, panel } = setup();
  vi.stubEnv("VITE_BUZZ_BUILDERLAB_APPS_DOMAIN", "");
  const target = "https://counter--workspace.apps.builderlab.xyz/report";
  await session.signIn();
  expect(panel.matches(target)).toBe(true);
  render(createElement(panel.component, { target } as PanelProps));
  expect(screen.getByLabelText("App website")).toBeInTheDocument();
  const lifetime = viewed.mock.lastCall?.[0].builderlab;
  expect(viewed.mock.lastCall?.[0].canResumeUrl).toBeUndefined();
  expect(lifetime?.storage).toBeTruthy();
  act(() => session.signOut());
  expect(lifetime?.signal.aborted).toBe(true);
  expect(screen.queryByLabelText("App website")).not.toBeInTheDocument();
  session.dispose();
});

it("gives a signed-in app the way back to sign-in, but not an app on its own browser login", async () => {
  const openSignIn = vi.fn();
  const { session, viewed, panel } = setup(true, openSignIn);
  await session.signIn();
  render(createElement(panel.component, { target: APP } as PanelProps));
  expect(viewed.mock.lastCall?.[0]).toMatchObject({
    url: APP,
    openSignIn,
  });
  // Another tenant's app signs in to its own website, not in Settings.
  render(
    createElement(panel.component, {
      target: "https://counter.apps.other.example/",
    } as PanelProps),
  );
  expect(viewed.mock.lastCall?.[0]).toMatchObject({
    storage: "builderlab-apps",
  });
  expect(viewed.mock.lastCall?.[0].openSignIn).toBeUndefined();
  session.dispose();
  cleanup();

  const unavailable = setup(false, openSignIn);
  render(
    createElement(unavailable.panel.component, { target: APP } as PanelProps),
  );
  expect(unavailable.viewed.mock.lastCall?.[0]).toMatchObject({
    storage: "builderlab-apps",
  });
  expect(unavailable.viewed.mock.lastCall?.[0].openSignIn).toBeUndefined();
  expect(openSignIn).not.toHaveBeenCalled();
  unavailable.session.dispose();
});

it("opens the app for its own browser login when Settings login is unavailable", () => {
  const { session, acquire, viewed, panel } = setup(false);
  vi.stubEnv("VITE_BUZZ_BUILDERLAB_URL", "");
  vi.stubEnv("VITE_BUZZ_BUILDERLAB_APPS_DOMAIN", "");
  render(createElement(panel.component, { target: APP } as PanelProps));
  expect(screen.getByLabelText("App website")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Sign in with Builderlab" }),
  ).not.toBeInTheDocument();
  const props = viewed.mock.lastCall?.[0];
  expect(props?.builderlab).toBeUndefined();
  expect(props?.storage).toBe("builderlab-apps");
  expect(acquire).not.toHaveBeenCalled();
  session.dispose();
});
