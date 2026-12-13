import { apiBasePath, type SignInServer } from "./agent-keys";
import type { UserAction } from "./card-layout";
import { httpsOrigin } from "./gateway";
import { httpsUrl } from "./message-data";

export const USER_ACTIONS = "v3/actions";

export type ActionFailure = {
  message: string;
  connectionUrl?: string | undefined;
};

const unavailable: ActionFailure = {
  message: "Actions aren't available in this community.",
};

export async function executeUserAction(
  identity: SignInServer,
  community: string,
  action: UserAction,
): Promise<ActionFailure | undefined> {
  const relay = httpsOrigin(community);
  const base = await apiBasePath(identity, relay);
  if (!base) return unavailable;
  let response: Awaited<ReturnType<SignInServer["request"]>>;
  try {
    response = await identity.request({
      path: `${base}${USER_ACTIONS}`,
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: action.id, payload: action.payload }),
      relay,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Authenticated operation is not granted"
    )
      return unavailable;
    throw error;
  }
  if (response.status === 200) {
    try {
      if (JSON.parse(response.body)?.action === action.id) return;
    } catch {}
    return {
      message:
        "Couldn't confirm the action. Check the incident before trying again.",
    };
  }
  if (response.status === 401)
    return { message: "Sign in to your community and try again." };
  if (response.status === 403) {
    try {
      const body = JSON.parse(response.body);
      if (body?.error === "provider_connection_required")
        return {
          message: "Connect your provider account and try again.",
          connectionUrl: httpsUrl(body.connectionUrl),
        };
    } catch {}
    return { message: "You don't have permission to run this action." };
  }
  if (response.status === 503)
    return {
      message: "This action is currently unavailable. Try again later.",
    };
  return { message: "The action failed. Try again." };
}
