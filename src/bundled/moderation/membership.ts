import type { EventData } from "../../features/relay/events";
import type { RelayData } from "../../features/relay/service";
import { communityFromScope } from "../../features/relay/gifs";
import {
  MEMBERSHIP_KIND,
  MODERATOR,
  membersFromSnapshot,
  type Member,
  type Role,
} from "./api";

export type MembershipSnapshot = Readonly<{
  status: "idle" | "loading" | "ready" | "error";
  members: readonly Member[] | null;
  role?: Role;
  /** The viewer's own roster entry, with its grants. */
  self?: Member;
  /** The displayed roster's version, to order a later confirmation against. */
  version?: RosterVersion;
  refreshing: boolean;
  error?: string;
}>;

const initial: MembershipSnapshot = Object.freeze({
  status: "idle",
  members: null,
  refreshing: false,
});
const INITIAL_READ_RETRY_MS = 1_000;
const MAX_READ_RETRY_MS = 30_000;
type RosterVersion = Readonly<{ created_at: number; id: string }>;
const newestFirst = (a: RosterVersion, b: RosterVersion) =>
  b.created_at - a.created_at || a.id.localeCompare(b.id);
const UNCONFIRMED =
  "Could not load members: the relay did not return the current list.";
const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

/** One verified community roster owner shared by Settings navigation and content. */
export function createCommunityMembership(relay: RelayData) {
  let value = initial;
  let key = "";
  let latestRoster: EventData | undefined;
  let controller: AbortController | undefined;
  // Accepted changes the writer has not shown yet, by the community that
  // received each command, with the roster that command was issued against.
  const expected = new Map<
    string,
    {
      reflects: (members: readonly Member[]) => boolean;
      before: RosterVersion | undefined;
    }
  >();
  // A live (not replayed) roster arrived during the current confirmation.
  let liveConfirmed = false;
  let disposed = false;
  let demands = 0;
  let stopLive: (() => void) | undefined;
  // The membership route came back while a read was in flight.
  let refreshAfterRead = false;
  let cancellationRetried = "";
  const listeners = new Set<() => void>();
  const publish = (next: MembershipSnapshot) => {
    value = Object.freeze(next);
    for (const listener of listeners) listener();
  };
  const current = () => {
    const connection = relay.snapshot();
    const nextKey = `${connection.generation}:${connection.status === "ready" ? (connection.scope ?? "") : ""}`;
    if (nextKey !== key) {
      key = nextKey;
      controller?.abort();
      stopLive?.();
      stopLive = undefined;
      refreshAfterRead = false;
      value = initial;
      latestRoster = undefined;
    }
    return connection;
  };
  const publishRoster = (
    event: EventData | undefined,
    author: string,
    viewer: string,
    refreshing = false,
    error?: string,
  ) => {
    const members = event ? membersFromSnapshot(event, author) : null;
    if (event) latestRoster = event;
    const self = members?.find((member) => member.pubkey === viewer);
    publish({
      status: "ready",
      members,
      ...(self ? { role: self.role, self } : {}),
      ...(event
        ? { version: { created_at: event.created_at, id: event.id } }
        : {}),
      refreshing,
      ...(error ? { error } : {}),
    });
  };
  /** `refresh` confirms with the writer; `force` reads even when a roster is
   * loading or shown; `recovery` keeps retrying a read that fails. */
  const load = async ({
    refresh = false,
    reacquired = false,
    force = false,
    recovery = false,
    retryDelay = INITIAL_READ_RETRY_MS,
  } = {}): Promise<void> => {
    const connection = current();
    if (
      disposed ||
      connection.status !== "ready" ||
      !connection.scope ||
      !connection.viewer
    )
      return;
    const viewer = connection.viewer;
    const community = communityFromScope(connection.scope);
    // An outstanding change is confirmed by the writer, whoever asks to load.
    const fresh = refresh || (!!community && expected.has(community));
    if (demands && !stopLive) {
      const session = connection.session;
      const subscribedKey = key;
      const stopEvents = session.subscribeLive(
        ({ events, replay }) => {
          if (disposed || !demands || subscribedKey !== key) return;
          const author = session.relayAuthor;
          if (!author) return;
          const latest = events
            .filter(
              (event) =>
                event.kind === MEMBERSHIP_KIND && event.pubkey === author,
            )
            .sort(newestFirst)[0];
          if (
            !latest ||
            (latestRoster && newestFirst(latest, latestRoster) >= 0)
          )
            return;
          // Replayed history shows a newer roster but confirms no write, and
          // only the writer confirms an accepted change.
          if (!replay) liveConfirmed = true;
          const confirmed = !replay && !(community && expected.has(community));
          publishRoster(
            latest,
            author,
            viewer,
            value.refreshing,
            confirmed ? undefined : value.error,
          );
        },
        { replay: true },
      );
      const membershipIsLive = () => {
        const state = session.live?.snapshot();
        return (
          state?.status === "connected" &&
          state.routes.some(
            (route) => route.id === "membership" && route.status === "live",
          )
        );
      };
      let wasLive = membershipIsLive();
      // A recovered membership route may have missed roster changes.
      const stopStatus = session.live?.subscribe(() => {
        const isLive = membershipIsLive();
        const established = isLive && !wasLive;
        wasLive = isLive;
        if (!established || disposed || !demands || subscribedKey !== key)
          return;
        if (value.refreshing) refreshAfterRead = true;
        else void load({ force: true, recovery: true });
      });
      stopLive = () => {
        stopEvents();
        stopStatus?.();
      };
    }
    if (
      !fresh &&
      !force &&
      (value.status === "loading" || (value.status === "ready" && !reacquired))
    )
      return;
    controller?.abort();
    const owner = new AbortController();
    controller = owner;
    refreshAfterRead = false;
    liveConfirmed = false;
    const capturedKey = key;
    const retained = value.status === "ready" ? value.members : null;
    publish({
      status: retained ? "ready" : "loading",
      members: retained,
      ...(value.role ? { role: value.role } : {}),
      ...(value.self ? { self: value.self } : {}),
      ...(value.version ? { version: value.version } : {}),
      refreshing: true,
    });
    try {
      if (!community) throw new Error("Choose a connected community");
      const author = connection.session.relayAuthor;
      if (!author) throw new Error("Community authority unavailable");
      const filter = {
        kinds: [MEMBERSHIP_KIND],
        authors: [author],
        limit: 1,
      };
      const settings = { fresh: true, signal: owner.signal };
      // Confirming a change reads only the writer's answer: a replica can
      // still serve the roster from before it, and live history merged into
      // a page confirms nothing.
      const events = fresh
        ? await connection.session.readRemote(
            [{ ...filter, consistency: "strong" }],
            settings,
          )
        : await connection.session.read([filter], settings);
      if (owner.signal.aborted || capturedKey !== key) return;
      const latest = [...events].sort(newestFirst)[0];
      const stale =
        !latest || (!!latestRoster && newestFirst(latest, latestRoster) > 0);
      const pending = expected.get(community);
      // The relay commits a change before acknowledging it, so a writer roster
      // at least as current as the display settles it by showing the change
      // or a later roster that superseded it.
      if (
        fresh &&
        pending &&
        latest &&
        !stale &&
        (pending.reflects(membersFromSnapshot(latest, author)) ||
          !pending.before ||
          newestFirst(latest, pending.before) < 0)
      )
        expected.delete(community);
      const held = fresh && expected.has(community);
      if (latestRoster && stale) {
        // A confirmation that saw no roster at least as new holds the change.
        const unconfirmed = held || (fresh && !liveConfirmed);
        publish({
          ...value,
          refreshing: false,
          ...(unconfirmed ? { error: UNCONFIRMED } : {}),
        });
        return;
      }
      publishRoster(
        latest,
        author,
        viewer,
        false,
        held ? UNCONFIRMED : undefined,
      );
    } catch (reason) {
      if (owner.signal.aborted || capturedKey !== key || disposed) return;
      if (
        reason instanceof DOMException &&
        reason.name === "AbortError" &&
        cancellationRetried !== capturedKey
      ) {
        cancellationRetried = capturedKey;
        // Retry the cancelled read as it was: only a refresh confirms a change.
        return load({
          refresh: fresh,
          reacquired,
          force: true,
          recovery,
          retryDelay,
        });
      }
      publish({
        status: value.members ? "ready" : "error",
        members: value.members,
        ...(value.role ? { role: value.role } : {}),
        ...(value.self ? { self: value.self } : {}),
        ...(value.version ? { version: value.version } : {}),
        refreshing: false,
        error: `Could not load members: ${message(reason)}`,
      });
      // With no roster to show, or after the route recovered, keep trying.
      if ((!retained || recovery) && demands) {
        setTimeout(() => {
          if (demands && !owner.signal.aborted && controller === owner)
            void load({
              force: true,
              recovery,
              retryDelay: Math.min(retryDelay * 2, MAX_READ_RETRY_MS),
            });
        }, retryDelay);
      }
    } finally {
      if (refreshAfterRead && controller === owner && demands && !disposed) {
        refreshAfterRead = false;
        void load({ force: true, recovery: true });
      }
    }
  };
  const relayChanged = () => {
    const before = key;
    const connection = current();
    for (const listener of listeners) listener();
    if (before !== key && demands && connection.status === "ready") void load();
  };
  const stop = relay.subscribe(relayChanged);
  return {
    snapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensure() {
      const reacquired = demands === 0;
      demands++;
      void load({ reacquired });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        demands--;
        if (!demands) {
          stopLive?.();
          stopLive = undefined;
          refreshAfterRead = false;
        }
      };
    },
    /** Reads the writer. With `reflects`, holds `community`, which took the
     * command against roster `before`, until its writer settles that change;
     * a receipt for another community waits until it is active again. */
    async refresh(
      reflects?: (members: readonly Member[]) => boolean,
      community?: string,
      before?: RosterVersion,
    ) {
      if (reflects && community) {
        expected.set(community, { reflects, before });
        const active = current();
        if (
          active.status !== "ready" ||
          !active.scope ||
          communityFromScope(active.scope) !== community
        )
          return;
      }
      return load({ refresh: true });
    },
    dispose() {
      disposed = true;
      stop();
      stopLive?.();
      controller?.abort();
      listeners.clear();
    },
  };
}

export type CommunityMembership = ReturnType<typeof createCommunityMembership>;
export const canManageMembership = (snapshot: MembershipSnapshot) =>
  snapshot.status === "ready" &&
  (snapshot.role === "owner" || snapshot.role === "admin");
/** Owners and admins manage the roster; moderators use only the message actions. */
export const canUseModeration = (snapshot: MembershipSnapshot) =>
  canManageMembership(snapshot) ||
  (snapshot.status === "ready" && !!snapshot.self?.grants.includes(MODERATOR));
