import { newMessageTarget } from "../channel-navigation/new-message-route";
import { RelayPolicyError, relayOrigin } from "../communities/destination";
import type { Communities } from "../communities/service";
import type { OpenFailure } from "../navigation/controller";
import type { OpenTarget } from "../navigation/targets";
import { messagePerson } from "./message-person";

export type UsernameMessageLink = Readonly<{
  username: string;
  communityOrigin: string;
}>;

/** Desktop ingress only. Resolve this handle inside the named community. */
export function parseUsernameMessageLink(
  href: string,
): UsernameMessageLink | null {
  if (!href.startsWith("buzz://dm/open?") || href.length > 4096) return null;
  try {
    const url = new URL(href);
    const usernames = url.searchParams.getAll("username");
    const relays = url.searchParams.getAll("relay");
    const username = usernames[0];
    const relay = relays[0];
    // Verified profile prefix search needs at least three characters.
    if (
      url.hash ||
      usernames.length !== 1 ||
      relays.length !== 1 ||
      !username ||
      !/^[A-Za-z0-9._-]{3,64}$/.test(username) ||
      !relay
    )
      return null;
    return {
      username: username.toLowerCase(),
      communityOrigin: relayOrigin(relay),
    };
  } catch {
    return null;
  }
}

type Result = { open: OpenTarget } | { fail: OpenFailure };

function waitFor<T>(
  read: () => T | undefined,
  subscribe: (listener: () => void) => () => void,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    function stop() {
      unsubscribe();
      signal.removeEventListener("abort", check);
    }
    function check() {
      try {
        signal.throwIfAborted();
        const value = read();
        if (value === undefined) return;
        stop();
        resolve(value);
      } catch (error) {
        stop();
        reject(error);
      }
    }
    const unsubscribe = subscribe(check);
    signal.addEventListener("abort", check, { once: true });
    check();
  });
}

export async function resolveUsernameMessageLink(
  communities: Pick<Communities, "open" | "retained">,
  { username, communityOrigin }: UsernameMessageLink,
  viewer: string,
  incoming: AbortSignal,
  retry = false,
): Promise<Result> {
  const signal = AbortSignal.any([incoming, AbortSignal.timeout(15_000)]);
  signal.throwIfAborted();
  const scope = { viewer, communityOrigin };
  // open() checks membership before acquiring a session. The regular scoped
  // navigation selects the community only after we have a recipient.
  let relay: ReturnType<Communities["open"]>;
  try {
    relay = communities.open(communityOrigin);
  } catch (error) {
    if (error instanceof RelayPolicyError) return { fail: "denied" };
    throw error;
  }
  if (!relay) return { fail: "denied" };
  // The shell only reconnects the selected community. A retained background
  // session can also need a fresh sign-in, but only on an explicit Try again.
  if (retry) {
    const current = relay.snapshot();
    if (current.status === "error" && !current.retrying) relay.tryAgain();
  }
  const connection = await waitFor(
    () => {
      const current = relay.snapshot();
      if (current.status === "error" && !current.retrying)
        throw new Error("The community could not connect.");
      if (
        current.status === "ready" &&
        !current.cached &&
        current.origin === communityOrigin &&
        current.viewer === viewer
      )
        return current;
    },
    relay.subscribe,
    signal,
  );
  const { session } = connection;
  // Cold-start roster admission invalidates in-flight reads. Wait for a
  // complete roster before looking up this person or deciding to draft.
  const { channels, live } = session;
  // A connection can be healthy even though its roster failed. ensureList
  // joins an in-flight read and respects the relay's cooldown. It may start
  // asynchronously, so ignore the old failure until the new read starts.
  const previousFailure =
    retry && channels.list().status === "error"
      ? live.snapshot().roster
      : undefined;
  if (previousFailure) {
    signal.throwIfAborted();
    if (communities.retained(scope)?.session !== session)
      return { fail: "unavailable" };
    channels.ensureList();
  }
  const ready = await waitFor(
    () => {
      const list = channels.list();
      const { roster } = live.snapshot();
      if (
        list.status === "error" &&
        roster !== previousFailure &&
        roster.state === "error" &&
        !roster.transient
      )
        return false;
      if (
        list.status === "ready" &&
        list.coverage !== "partial" &&
        list.rosterAsOf !== undefined &&
        !list.channels.some((channel) => channel.metadataPending)
      )
        return true;
    },
    (check) => {
      const stopList = channels.subscribeList(check);
      const stopLive = live.subscribe(check);
      return () => {
        stopList();
        stopLive();
      };
    },
    signal,
  );
  if (!ready || communities.retained(scope)?.session !== session)
    return { fail: "unavailable" };
  // A background community may not have loaded its archives yet. Join the
  // shared read without cancelling it when the link expires. As in people
  // search, use the last known list if archive discovery is unavailable.
  const { archives } = session;
  signal.throwIfAborted();
  void archives.ensure();
  await waitFor(
    () => (archives.snapshot().status === "loading" ? undefined : true),
    archives.subscribe,
    signal,
  );
  if (communities.retained(scope)?.session !== session)
    return { fail: "unavailable" };
  const pubkey = await session.uniqueVerifiedUsername(username, signal);
  signal.throwIfAborted();
  if (communities.retained(scope)?.session !== session)
    return { fail: "unavailable" };
  if (!pubkey || pubkey === viewer) return { fail: "not-found" };
  const destination = await messagePerson(session, pubkey, signal);
  signal.throwIfAborted();
  if (communities.retained(scope)?.session !== session)
    return { fail: "unavailable" };
  return {
    open:
      "channelId" in destination
        ? {
            version: 1,
            kind: "conversation",
            scope,
            channelId: destination.channelId,
          }
        : newMessageTarget(scope, destination.draftTo),
  };
}
