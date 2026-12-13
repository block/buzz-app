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
  apiBasePath: string | null = "/api/",
) {
  const request = vi.fn<SignInServer["request"]>(async () => ({
    ...reply,
    headers: {},
  }));
  const forCommunity = vi.fn(() => ({
    recheck: async () => ({
      authority: apiBasePath ? { apiBasePath } : null,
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

it("sends nothing in a community without a sign-in server", async () => {
  const { request, identity } = server({ status: 200, body: "" }, null);
  await expect(executeUserAction(identity, RELAY, action)).resolves.toEqual({
    message: "Actions aren't available in this community.",
  });
  expect(request).not.toHaveBeenCalled();
});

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
