import { coversCommunity } from "../../features/federated-identity/community-hosts";
import type { SignInServer } from "./agent-keys";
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
const signedOut: ActionFailure = {
  message: "Sign in to your community and try again.",
};
export const unconfirmed: ActionFailure = {
  message:
    "Couldn't confirm the action. Check the incident before trying again.",
};

export async function executeUserAction(
  identity: SignInServer,
  community: string,
  action: UserAction,
): Promise<ActionFailure | undefined> {
  const relay = httpsOrigin(community);
  const session = await identity.forCommunity?.(relay).recheck?.();
  const authority = session?.authority;
  // A community no sign-in server covers falls back to the build's own
  // server, whose account must not act for it.
  if (!authority || !coversCommunity(authority.communityHosts, relay))
    return unavailable;
  if (session.status !== "signed-in") return signedOut;
  let response: Awaited<ReturnType<SignInServer["request"]>>;
  try {
    response = await identity.request({
      path: `${authority.apiBasePath}${USER_ACTIONS}`,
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
  switch (response.status) {
    case 200:
      try {
        if (JSON.parse(response.body)?.action === action.id) return;
      } catch {}
      return unconfirmed;
    case 401:
      return signedOut;
    case 403:
      try {
        const body = JSON.parse(response.body);
        if (body?.error === "provider_connection_required")
          return {
            message: "Connect your provider account and try again.",
            connectionUrl: httpsUrl(body.connectionUrl),
          };
      } catch {}
      return { message: "You don't have permission to run this action." };
    case 404:
    case 405:
    case 501:
      return unavailable;
    case 503:
      return {
        message: "This action is currently unavailable. Try again later.",
      };
    default:
      return { message: "The action failed. Try again." };
  }
}
