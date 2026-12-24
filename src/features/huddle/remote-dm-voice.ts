import type { Agents } from "../agents/service";
import type { RelayData, RelaySnapshot } from "../relay/service";
import type { RelaySession } from "../relay/session";
import { remoteVoiceParents } from "./dm-agent";
import { huddleRoom } from "./lifecycle";
import type { EventData } from "../relay/events";
import { recentHuddles } from "./discovery";
import type { HuddleSnapshot, Huddles } from "./service";
import type { VoiceCallSnapshot } from "./voice";

const idle: HuddleSnapshot = { phase: "idle", muted: false, participants: [] };
// 1,024 UUIDs fit the reader's 64 KiB budget and the relay's 2,048 #h limit.
const PARENTS_PER_VIEW = 1024;
type EventView = ReturnType<RelaySession["observe"]>;

/** A peer may have several devices. A leave retires its admission, not its key.
 * Only current-generation relay evidence can request a native seat. */
function ownerAdmissions(
  events: readonly EventData[],
  room: string,
  parent: string,
  authority: string | undefined,
  owner: string,
) {
  if (!authority) return [];
  const scoped = events.filter(
    (event) =>
      event.pubkey === authority &&
      [48101, 48102].includes(event.kind) &&
      huddleRoom(event) === room &&
      event.tags.some(([tag, value]) => tag === "h" && value === parent),
  );
  const records = scoped.flatMap((event) => {
    const body = JSON.parse(event.content);
    if (
      typeof body.generation !== "string" ||
      !body.generation ||
      typeof body.admission_id !== "string" ||
      !body.admission_id
    )
      return [];
    return [
      {
        event,
        generation: body.generation as string,
        admission: body.admission_id as string,
      },
    ];
  });
  records.sort((a, b) => {
    if (/^\d+$/.test(a.generation) && /^\d+$/.test(b.generation)) {
      const difference = BigInt(b.generation) - BigInt(a.generation);
      if (difference !== 0n) return difference > 0n ? 1 : -1;
    }
    return (
      b.event.created_at - a.event.created_at ||
      b.event.id.localeCompare(a.event.id)
    );
  });
  // A delayed teardown from a retired opaque epoch cannot supersede a new join.
  const generation = records.find(
    ({ event }) => event.kind === 48101,
  )?.generation;
  const owned = records.filter(
    (record) =>
      record.generation === generation &&
      record.event.tags.some(([tag, value]) => tag === "p" && value === owner),
  );
  const left = new Set(
    owned
      .filter(({ event }) => event.kind === 48102)
      .map(({ admission }) => admission),
  );
  return [
    ...new Set(
      owned
        .filter(
          ({ event, admission }) =>
            event.kind === 48101 && !left.has(admission),
        )
        .map(({ admission }) => admission),
    ),
  ].sort();
}

/** A phone can supply the owner's audio while this desktop hosts their agent.
 * Only an eligible agent explicitly added to the room can receive a seat.
 * The native connection independently verifies membership and owner presence. */
export function remoteVoiceCalls(relay: RelayData, agents: Agents) {
  let connection: RelaySnapshot | undefined;
  const views = new Map<string, EventView>();
  let parents: ReturnType<typeof remoteVoiceParents> = [];
  let stopChannels: (() => void) | undefined;
  let stopChoices: (() => void) | undefined;
  let snapshot: VoiceCallSnapshot = idle;
  let admissions: string[] = [];
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();
  function publish(next: VoiceCallSnapshot) {
    if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }
  function refresh() {
    clearTimeout(timer);
    const current = connection;
    if (
      !current?.scope ||
      !current.origin ||
      !current.viewer ||
      current.status !== "ready" ||
      current.cached
    ) {
      admissions = [];
      publish(idle);
      return;
    }
    const { scope, viewer, origin } = current;
    const now = Date.now() / 1000;
    let deadline: number | undefined;
    const eventsByParent = new Map<string, EventData[]>();
    for (const view of views.values()) {
      for (const event of view.snapshot().events) {
        if (
          event.kind === 48100 &&
          event.created_at > now &&
          event.created_at <= now + 30
        )
          deadline = Math.min(deadline ?? Infinity, event.created_at);
        for (const [tag, id] of event.tags) {
          if (tag !== "h" || !id) continue;
          const events = eventsByParent.get(id);
          if (events) events.push(event);
          else eventsByParent.set(id, [event]);
        }
      }
    }
    const calls = parents
      .flatMap(({ parent, voiceAgents }) => {
        const events = eventsByParent.get(parent.id);
        if (!events) return [];
        return recentHuddles(
          events,
          parent.id,
          current.session.relayAuthor,
          now,
        ).flatMap((room) => {
          const admissions = ownerAdmissions(
            events,
            room.id,
            parent.id,
            current.session.relayAuthor,
            viewer,
          );
          if (!admissions.length) return [];
          return [{ room, parent, admissions, voiceAgents }];
        });
      })
      .sort(
        (a, b) =>
          b.room.startedAt - a.room.startedAt ||
          a.room.id.localeCompare(b.room.id),
      );
    const call = calls[0];
    if (!call) {
      admissions = [];
      publish(idle);
    } else {
      if (
        snapshot.room !== call.room.id ||
        !call.admissions.some((id) => admissions.includes(id))
      )
        epoch++;
      admissions = call.admissions;
      publish({
        phase: "connected",
        id: `remote:${call.room.id}:${epoch}`,
        room: call.room.id,
        destination: {
          scope,
          viewer,
          relayUrl: origin,
          channelId: call.parent.id,
          channelName: call.parent.name,
        },
        participants: [viewer],
        muted: false,
        remoteVoiceAgents: call.voiceAgents,
      });
      deadline = Math.min(deadline ?? Infinity, call.room.startedAt + 3600);
    }
    if (deadline !== undefined)
      timer = setTimeout(refresh, Math.max(1, (deadline - now) * 1000));
  }

  function watch() {
    const current = connection;
    if (!current || disposed) return;
    parents = remoteVoiceParents(current, agents);
    const batches = new Map<string, string[]>();
    // A Solo backlog must not consume the DM catch-up limit.
    for (const type of ["dm", "solo"]) {
      const ids = parents
        .filter(({ parent }) => parent.channelType === type)
        .map(({ parent }) => parent.id)
        .sort();
      for (let offset = 0; offset < ids.length; offset += PARENTS_PER_VIEW) {
        const batch = ids.slice(offset, offset + PARENTS_PER_VIEW);
        batches.set(batch.join(":"), batch);
      }
    }
    for (const [key, view] of views) {
      if (batches.has(key)) continue;
      view.dispose();
      views.delete(key);
    }
    const since = Math.floor(Date.now() / 1000) - 3600;
    const added: EventView[] = [];
    for (const [key, ids] of batches) {
      if (views.has(key)) continue;
      const view = current.session.observe([
        { kinds: [48100, 48101, 48102, 48103], "#h": ids, since, limit: 500 },
      ]);
      views.set(key, view);
      view.subscribe(refresh);
      added.push(view);
    }
    refresh();
    for (const view of added) void view.refresh();
  }
  function retireViews() {
    for (const view of views.values()) view.dispose();
    views.clear();
  }
  function connect() {
    const next = relay.snapshot();
    if (
      connection?.session === next.session &&
      connection.status === next.status &&
      connection.cached === next.cached
    ) {
      connection = next;
      watch();
      return;
    }
    stopChannels?.();
    stopChoices?.();
    retireViews();
    connection = next;
    publish(idle);
    stopChannels = next.session.channels.subscribeList(watch);
    stopChoices = next.session.agentChoices.subscribe(watch);
    next.session.agentChoices.ensure(false, true);
    watch();
  }
  const stopRelay = relay.subscribe(connect);
  const stopAgents = agents.subscribe(watch);
  connect();
  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      stopRelay();
      stopAgents();
      stopChannels?.();
      stopChoices?.();
      retireViews();
      publish(idle);
      listeners.clear();
    },
  };
}

/** One seat owner arbitrates local and phone calls, preserving native exclusivity. */
export function withRemoteVoiceCalls(
  huddles: Huddles,
  remote: ReturnType<typeof remoteVoiceCalls>,
) {
  return {
    snapshot: () => {
      const local = huddles.snapshot();
      return ["connecting", "connected", "leaving"].includes(local.phase)
        ? local
        : remote.snapshot();
    },
    subscribe(listener: () => void) {
      const local = huddles.subscribe(listener),
        other = remote.subscribe(listener);
      return () => {
        local();
        other();
      };
    },
    voiceListening: huddles.voiceListening,
    voiceThinking: huddles.voiceThinking,
  };
}
