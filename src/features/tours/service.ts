import { Service, type Context } from "@deepseek-ai/cordis";
import type { Seen } from "../seen/service";

/** "welcome" introduces Buzz to someone new to it; "whats-new" explains a
 * change to people who used Buzz before the change. */
export type TourKind = "welcome" | "whats-new";

export type TourRequest = {
  /** `<plugin-id>/<name>`. Seen remembers the tour under this key, so a new
   * key shows an updated tour again. */
  key: string;
  kind: TourKind;
  /** Higher goes first when several are due. 0 by default. */
  priority?: number | undefined;
};

/**
 * Takes turns between introductions that open on their own, such as tours, so
 * a person gets at most one a day, the most important first. Anything opened
 * only because the person asked for it doesn't need a turn.
 */
export interface Tours {
  /** Asks for a turn while the tour can show; the returned function withdraws
   * the request. A tour keeps its turn until it ends, so one withdrawn while
   * shown, such as behind another page, resumes when it asks again. */
  request(tour: TourRequest): () => void;
  /** The key of the tour whose turn it is, if any. */
  current(): string | undefined;
  /** The tour finished or was closed: Seen remembers it, and it gives up its
   * turn. */
  end(key: string): void;
  subscribe(listener: () => void): () => void;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    tours?: Tours;
  }
}

/** Set once for someone whose account Buzz created: only they get welcome
 * tours, and the "what's new" tours of the version they started on count as
 * seen. */
export const newToBuzzKey = "buzz.tours/new-to-buzz";

/** How long to wait after the last tour asks before choosing one, so every
 * tour due as the app opens gets a say. */
const SETTLE_MS = 1000;

/** Set the day a tour first shows, local time. */
const shownOn = (now: Date) =>
  `buzz.tours/shown-${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

type Identity = {
  /** The key this run created, if it did: someone new to Buzz. */
  created(): string | undefined;
  subscribe(listener: () => void): () => void;
};

export class ToursService extends Service implements Tours {
  private readonly seen: Seen;
  private readonly identity: Identity | undefined;
  /** Every tour that asked this run, so one withdrawn can keep its turn. */
  private readonly known = new Map<string, TourRequest>();
  /** The tours asking now, in the order they asked. */
  private readonly requests = new Map<string, TourRequest>();
  /** The tour given today's turn, until it ends. */
  private holder: string | undefined;
  private turn: string | undefined;
  private settling: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(ctx: Context, seen: Seen, identity?: Identity) {
    super(ctx, "tours");
    this.seen = seen;
    this.identity = identity;
    ctx.effect(() => {
      const stops = [
        seen.subscribe(this.refresh),
        identity?.subscribe(this.refresh),
      ];
      this.refresh();
      return () => {
        for (const stop of stops) stop?.();
        this.known.clear();
        this.requests.clear();
        this.holder = undefined;
        this.turn = undefined;
        clearTimeout(this.settling);
        this.settling = undefined;
        this.listeners.clear();
      };
    });
  }

  request = (tour: TourRequest): (() => void) => {
    const entry = { ...tour };
    this.known.set(entry.key, entry);
    this.requests.set(entry.key, entry);
    clearTimeout(this.settling);
    this.settling = undefined;
    this.refresh();
    return () => {
      if (this.requests.get(entry.key) !== entry) return;
      this.requests.delete(entry.key);
      this.update();
    };
  };

  current = (): string | undefined => this.turn;

  end = (key: string): void => {
    this.seen.mark(key);
    if (this.holder === key) this.holder = undefined;
    this.update();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private refresh = () => {
    this.welcome();
    this.update();
  };

  /** Someone new to Buzz: what's new in this version is new to them anyway.
   * Seen learns the account a moment after it's created, so this runs again
   * on every change; marking is idempotent. */
  private welcome() {
    if (!this.identity?.created() || this.seen.has(newToBuzzKey) === undefined)
      return;
    this.seen.mark(newToBuzzKey);
    for (const tour of this.known.values())
      if (tour.kind === "whats-new") this.seen.mark(tour.key);
  }

  private due(key: string) {
    const tour = this.known.get(key);
    return (
      !!tour &&
      this.seen.has(key) === false &&
      (tour.kind !== "welcome" || this.seen.has(newToBuzzKey) === true)
    );
  }

  /** The tour holding the turn, while it's asking. */
  private pick(): string | undefined {
    if (this.holder && !this.due(this.holder)) this.holder = undefined;
    return this.holder && this.requests.has(this.holder)
      ? this.holder
      : undefined;
  }

  /** Gives today's turn to the most important tour due, if none has had it. */
  private choose = () => {
    this.settling = undefined;
    const today = shownOn(new Date());
    if (this.holder || this.seen.has(today) !== false) return;
    let next: TourRequest | undefined;
    for (const tour of this.requests.values())
      if (
        this.due(tour.key) &&
        (!next || (tour.priority ?? 0) > (next.priority ?? 0))
      )
        next = tour;
    if (!next) return;
    this.holder = next.key;
    this.seen.mark(today);
    this.update();
  };

  private update() {
    const next = this.pick();
    if (
      !this.holder &&
      this.settling === undefined &&
      this.seen.has(shownOn(new Date())) === false &&
      [...this.requests.keys()].some((key) => this.due(key))
    )
      this.settling = setTimeout(this.choose, SETTLE_MS);
    if (next === this.turn) return;
    this.turn = next;
    for (const listener of [...this.listeners]) listener();
  }
}
