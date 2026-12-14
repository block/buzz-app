import { expect, it, vi } from "vitest";
import type { SignInServer } from "./agent-keys";
import { executeUserAction } from "./user-actions";

const RELAY = "https://relay.example.org";
const action = {
  id: "pagerduty.incident.acknowledge",
  payload: { incidentId: "PABC123" },
};

function server(
  reply: Readonly<{ status: number; body: string }>,
  session: Readonly<{
    apiBasePath?: string | null;
    status?: string;
    communityHosts?: readonly string[];
  }> = {},
) {
  const {
    apiBasePath = "/api/",
    status = "signed-in",
    communityHosts = ["relay.example.org"],
  } = session;
  const request = vi.fn<SignInServer["request"]>(async () => ({
    ...reply,
    headers: {},
  }));
  const forCommunity = vi.fn(() => ({
    recheck: async () => ({
      status,
      authority: apiBasePath ? { apiBasePath, communityHosts } : null,
    }),
  }));
  return {
    request,
    identity: { request, forCommunity } as unknown as SignInServer,
  };
}

it("posts the action to the community's sign-in server", async () => {
  const { request, identity } = server({
    status: 200,
    body: JSON.stringify({ action: action.id }),
  });
  await expect(
    executeUserAction(identity, "wss://relay.example.org", action),
  ).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: "/api/v3/actions",
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ action: action.id, payload: action.payload }),
    relay: RELAY,
  });
});

it.each([
  ["without a sign-in server", { apiBasePath: null }],
  [
    "the build's own signed-in server doesn't cover",
    { communityHosts: ["*.other.example.org"] },
  ],
])("sends nothing in a community %s", async (_, session) => {
  const { request, identity } = server({ status: 200, body: "" }, session);
  await expect(executeUserAction(identity, RELAY, action)).resolves.toEqual({
    message: "Actions aren't available in this community.",
  });
  expect(request).not.toHaveBeenCalled();
});

it.each(["signed-out", "reauthentication-required", "restoring"])(
  "asks a %s person to sign in without sending",
  async (status) => {
    const { request, identity } = server({ status: 200, body: "" }, { status });
    await expect(executeUserAction(identity, RELAY, action)).resolves.toEqual({
      message: "Sign in to your community and try again.",
    });
    expect(request).not.toHaveBeenCalled();
  },
);

it("reports a build whose sign-in server doesn't grant actions", async () => {
  const { request, identity } = server({ status: 200, body: "" });
  request.mockRejectedValueOnce(
    new Error("Authenticated operation is not granted"),
  );
  await expect(executeUserAction(identity, RELAY, action)).resolves.toEqual({
    message: "Actions aren't available in this community.",
  });
  request.mockRejectedValueOnce(new Error("offline"));
  await expect(executeUserAction(identity, RELAY, action)).rejects.toThrow(
    "offline",
  );
});

it.each([
  [
    200,
    "{}",
    "Couldn't confirm the action. Check the incident before trying again.",
  ],
  [
    200,
    "<html>",
    "Couldn't confirm the action. Check the incident before trying again.",
  ],
  [401, "", "Sign in to your community and try again."],
  [403, "", "You don't have permission to run this action."],
  [404, "", "Actions aren't available in this community."],
  [405, "", "Actions aren't available in this community."],
  [501, "", "Actions aren't available in this community."],
  [503, "", "This action is currently unavailable. Try again later."],
  [500, "", "The action failed. Try again."],
])("explains an HTTP %i reply of %j", async (status, body, message) => {
  const { identity } = server({ status, body });
  await expect(executeUserAction(identity, RELAY, action)).resolves.toEqual({
    message,
  });
});

it.each([
  [
    "https://identity.example.org/connections",
    "https://identity.example.org/connections",
  ],
  ["javascript:alert(1)", undefined],
  ["https://user:password@example.org/connections", undefined],
  [undefined, undefined],
])(
  "links a missing provider connection only to a safe URL (%s)",
  async (connectionUrl, linked) => {
    const { identity } = server({
      status: 403,
      body: JSON.stringify({
        error: "provider_connection_required",
        connectionUrl,
      }),
    });
    await expect(executeUserAction(identity, RELAY, action)).resolves.toEqual({
      message: "Connect your provider account and try again.",
      connectionUrl: linked,
    });
  },
);
