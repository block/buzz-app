// Which computer runs each of the owner's agents, as its record on its home
// community's relay says (NIP-PMA), and moving one to this computer. Native
// reads and writes the records and alone handles the key in them: nothing here
// ever sees it.
import type { ProtectionBinding } from "../agent-protection/service";
import type { AgentStore } from "./store";

/** An agent's record as native read it. */
export type AgentRecordSummary = Readonly<{
  pubkey: string;
  /** The version this describes, which a move names. */
  revision: string;
  state: "here" | "elsewhere" | "deleted" | "unreadable";
  /** The name of the computer that runs it. */
  computer?: string;
  /** Its settings and its watches and timers are all on the relay. */
  ready: boolean;
  /** It moved away, and this computer still has its key. */
  kept: boolean;
  protection?: ProtectionBinding;
}>;
export type AgentRecordListing = Readonly<{
  /** Whether the community's relay keeps these records. */
  supported: boolean;
  records: readonly AgentRecordSummary[];
}>;
export type MoveRequest = Readonly<{
  pubkey: string;
  home: string;
  revision: string;
  name: string;
  agentType: string;
  memberships: readonly Readonly<{
    relay: string;
    picture: string | null;
    about: string | null;
  }>[];
}>;
export type Moved =
  | Readonly<{
      status: "here";
      pubkey: string;
      /** When it moved: it answers messages from then on. */
      since: number;
      signedIn: boolean;
    }>
  | Readonly<{ status: "changed"; pubkey: string }>;
/** What native answers a claim: whether this copy of the app runs the agent,
 * or why this computer may not. */
export type ClaimAnswer =
  | boolean
  | Readonly<{ elsewhere: string }>
  | Readonly<{ deleted: true }>;
export type MovesNative = Readonly<{
  /** The owner's records in a community, once each agent set up here whose
   * home it is has one. */
  records(community: string): Promise<AgentRecordListing>;
  moveHere(request: MoveRequest): Promise<Moved>;
  /** Settles the moves here an earlier run left unfinished. */
  resumeMoves(community: string): Promise<readonly Moved[]>;
  /** Takes an agent that runs elsewhere off this computer's list, keeping its
   * key; false when it runs here after all. */
  moveAway(pubkey: string): Promise<boolean>;
  /** Deletes the key kept of one that moved away. */
  forgetMoved(pubkey: string): Promise<void>;
  recordReady(pubkey: string, ready: boolean): Promise<void>;
  recordDeleted(pubkey: string): Promise<void>;
}>;

/** What to show before an agent moves here. */
export type MoveCheck = Readonly<{
  /** Names what was checked; a move of anything newer is refused. */
  revision: string;
  /** The computer it moves from. */
  computer: string;
  /** Why it can't move here now. */
  blocked?: string;
  /** Its watches and timers may be only on that computer, and stay there. */
  attentionStays: boolean;
}>;
export type AgentMoves = Readonly<{
  /** The agent's record, where its home community keeps them. */
  record(pubkey: string): AgentRecordSummary | undefined;
  /** Reads the record again and checks that the agent could run here. */
  check(pubkey: string): Promise<MoveCheck>;
  /** Moves it here. `changed` when its record isn't the checked one now:
   * nothing was done. */
  moveHere(pubkey: string, revision: string): Promise<Moved["status"]>;
  /** Deletes the key this computer kept of an agent that moved away. */
  forget(pubkey: string): Promise<void>;
}>;

/** An agent in one community's list. */
export type MoveMembership = Readonly<{
  origin: string;
  relay: string;
  name: string;
  type: string;
  picture?: string;
  /** Its profile's description there. */
  about?: string;
}>;
export type AgentMovesHost = Readonly<{
  native: MovesNative;
  /** The communities connected now. */
  origins(): readonly string[];
  /** The communities whose lists show the agent, not archived there. */
  listed(pubkey: string): Promise<readonly MoveMembership[]>;
  /** Why an agent of this type, under this policy, can't run here. */
  cannotRun(type: string, protection?: ProtectionBinding): string | undefined;
  /** Whether the settings a new computer starts it from are on the relay. */
  settingsSaved(home: string, pubkey: string, type: string): Promise<boolean>;
  /** Runs `move` while nothing here drops the agent's local settings. */
  arriving<T>(pubkey: string, move: () => Promise<T>): Promise<T>;
  /** It runs here now: starts it from messages after `since`. */
  arrived(
    pubkey: string,
    home: string,
    since: number,
    ready: boolean,
  ): Promise<void>;
  /** It is off this computer's list: drops what waited for it. */
  departed(pubkey: string): Promise<void>;
  /** Whether a turn of it is still working here. */
  working(pubkey: string): boolean;
  /** Whether its settings, watches and timers are all on the relay now;
   * undefined while that isn't known. */
  ready(pubkey: string): boolean | undefined;
  changed(): void;
}>;

export const CONSIDERED_PREFIX = "buzz.agents.moved-here.v1:";
/** The communities an agent that moved to this computer was added to, or left
 * out of, here already; undefined for one that never moved. */
export function considered(storage: AgentStore, pubkey: string) {
  try {
    const saved: unknown = JSON.parse(
      storage.get(CONSIDERED_PREFIX + pubkey) ?? "null",
    );
    return Array.isArray(saved) ? (saved as readonly string[]) : undefined;
  } catch {
    return undefined;
  }
}
export const saveConsidered = (
  storage: AgentStore,
  pubkey: string,
  origins: readonly string[] | undefined,
) =>
  storage.set(
    CONSIDERED_PREFIX + pubkey,
    origins ? JSON.stringify(origins) : null,
  );

const RETRY_MS = 60_000;
const warn = (text: string) => (error: unknown) => console.warn(text, error);

export class MoveCoordinator implements AgentMoves {
  private readonly listings = new Map<string, AgentRecordListing>();
  private readonly reading = new Map<string, Promise<void>>();
  /** Agents being taken off this computer's list, and when one that failed
   * may be tried again. */
  private readonly leaving = new Map<string, number>();
  /** The same for a change of `ready`. */
  private readonly saving = new Map<string, number>();
  private savingNow = false;
  private drops = 0;
  constructor(private readonly host: AgentMovesHost) {}

  private found(pubkey: string) {
    for (const [origin, { records }] of this.listings) {
      const record = records.find((entry) => entry.pubkey === pubkey);
      if (record) return { home: origin, record };
    }
    return undefined;
  }
  record = (pubkey: string) => this.found(pubkey)?.record;

  /** Reads a community's records, then finishes moves here that stopped. One
   * that fails is read again when the community next connects. */
  sync(origin: string): Promise<void> {
    const running = this.reading.get(origin);
    if (running) return running;
    const work = (async () => {
      await this.read(origin);
      if (!this.listings.get(origin)?.supported) return;
      for (const moved of await this.host.native.resumeMoves(origin))
        if (moved.status === "here") await this.settle(origin, moved);
    })()
      .catch(warn("Where agents run was not read"))
      .finally(() => {
        if (this.reading.get(origin) === work) this.reading.delete(origin);
      });
    this.reading.set(origin, work);
    return work;
  }
  private async read(origin: string) {
    const { drops } = this;
    const listing = await this.host.native.records(origin);
    if (drops !== this.drops) return;
    this.listings.set(origin, listing);
    this.host.changed();
  }
  /** Forgets a community whose connection or account went. */
  drop(origin: string) {
    this.drops++;
    this.listings.delete(origin);
    this.reading.delete(origin);
  }

  check = async (pubkey: string): Promise<MoveCheck> => {
    const last = this.found(pubkey);
    if (!last) throw new Error("This agent can't be moved from here");
    await this.read(last.home);
    const now = this.found(pubkey);
    if (!now) throw new Error("This agent can't be moved from here");
    const { home, record } = now;
    const computer = record.computer ?? "another computer";
    const blocked = await this.blocked(pubkey, home, record, computer);
    return {
      revision: record.revision,
      computer,
      attentionStays: !record.ready,
      ...(blocked && { blocked }),
    };
  };
  private async blocked(
    pubkey: string,
    home: string,
    record: AgentRecordSummary,
    computer: string,
  ) {
    if (record.state === "deleted") return "This agent was deleted.";
    if (record.state === "unreadable")
      return "Buzz can't read this agent's record. Update Buzz, then try again.";
    const at = (await this.host.listed(pubkey)).find(
      ({ origin }) => origin === home,
    );
    if (!at)
      return "This agent left the community that keeps its settings, so it can't be moved.";
    const cannot = this.host.cannotRun(at.type, record.protection);
    if (cannot) return cannot;
    if (!(await this.host.settingsSaved(home, pubkey, at.type)))
      return `Its settings aren't on the relay yet. Open Buzz on ${computer} once so this agent can be moved.`;
    return undefined;
  }

  moveHere = async (pubkey: string, revision: string) => {
    const { blocked, ...checked } = await this.check(pubkey);
    if (checked.revision !== revision) return "changed";
    if (blocked) throw new Error(blocked);
    const home = this.found(pubkey)?.home ?? "";
    const memberships = await this.host.listed(pubkey);
    const at = memberships.find(({ origin }) => origin === home);
    if (!at) throw new Error("This agent can't be moved from here");
    const moved = await this.host.arriving(pubkey, async () => {
      const moved = await this.host.native.moveHere({
        pubkey,
        home: at.relay,
        revision,
        name: at.name,
        agentType: at.type,
        memberships: memberships.map(({ relay, picture, about }) => ({
          relay,
          picture: picture ?? null,
          about: about ?? null,
        })),
      });
      if (moved.status === "here")
        await this.host.arrived(
          pubkey,
          home,
          moved.since,
          !checked.attentionStays,
        );
      return moved;
    });
    await this.read(home).catch(warn("Where agents run was not read"));
    return moved.status;
  };
  private async settle(
    home: string,
    moved: Extract<Moved, { status: "here" }>,
  ) {
    const { pubkey, since } = moved;
    await this.host.arriving(pubkey, () =>
      this.host.arrived(
        pubkey,
        home,
        since,
        this.record(pubkey)?.ready ?? false,
      ),
    );
    await this.read(home);
  }

  forget = async (pubkey: string) => {
    const home = this.found(pubkey)?.home;
    await this.host.native.forgetMoved(pubkey);
    if (home) await this.read(home);
  };

  /** A claim found that the agent runs on another computer, or was deleted:
   * once its running turn is done, it goes off this computer's list. Native
   * reads the record again first. */
  away(pubkey: string) {
    if (
      (this.leaving.get(pubkey) ?? 0) > Date.now() ||
      this.host.working(pubkey)
    )
      return;
    this.leaving.set(pubkey, Number.POSITIVE_INFINITY);
    void this.leave(pubkey).then(
      () => this.leaving.delete(pubkey),
      (error) => {
        this.leaving.set(pubkey, Date.now() + RETRY_MS);
        warn("A moved agent was not taken off this computer's list")(error);
      },
    );
  }
  private async leave(pubkey: string) {
    if (!(await this.host.native.moveAway(pubkey))) return;
    await this.host.departed(pubkey);
    const home = this.found(pubkey)?.home;
    await Promise.all(
      (home ? [home] : this.host.origins()).map((origin) => this.sync(origin)),
    );
  }

  /** Says on each record of an agent that runs here whether all of it is on
   * the relay, when that changed: one at a time, then one read for them all. */
  saveReady() {
    if (this.savingNow) return;
    const due = [...this.listings].flatMap(([home, { records }]) =>
      records.flatMap(({ pubkey, state, ready }) => {
        if (state !== "here" || (this.saving.get(pubkey) ?? 0) > Date.now())
          return [];
        const next = this.host.ready(pubkey);
        return next === undefined || next === ready
          ? []
          : [{ home, pubkey, next }];
      }),
    );
    if (!due.length) return;
    this.savingNow = true;
    void (async () => {
      for (const { pubkey, next } of due)
        await this.host.native
          .recordReady(pubkey, next)
          .catch(warn("An agent's record was not updated"));
      for (const home of new Set(due.map(({ home }) => home)))
        await this.read(home).catch(warn("Where agents run was not read"));
    })().finally(() => {
      // Not at once, even when saved: a record it could not change, as one
      // just moved, would otherwise be tried again straight away.
      for (const { pubkey } of due)
        this.saving.set(pubkey, Date.now() + RETRY_MS);
      this.savingNow = false;
      setTimeout(() => this.saveReady(), RETRY_MS);
    });
  }
}
