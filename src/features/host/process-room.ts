// Helpers for a plugin's starts that may make room at the host's process
// limit (`HostProcessOptions.makeRoom`) only while someone waits on them.
import {
  PROCESS_LIMIT,
  type HostProcess,
  type HostProcessOptions,
} from "./service";

type MakeRoom = HostProcessOptions["makeRoom"];
type Start = (id: string, options?: HostProcessOptions) => Promise<HostProcess>;

/** Who waits on shared work, such as a check several callers join: its
 * starts may make room while anyone who joined still waits, and stop asking
 * once all of them have stopped waiting. */
export class RoomWanted {
  private waiting = 0;
  private unwanted = new AbortController();
  private readonly leaving = new Map<() => void, AbortSignal>();
  /** While someone waits: the `makeRoom` option for the work's starts. */
  get makeRoom(): MakeRoom {
    return this.waiting > 0 ? { signal: this.unwanted.signal } : undefined;
  }
  /** One more caller waits, until `signal` aborts. Once everyone who joined
   * has stopped waiting the work is unwanted for good: a later caller adds no
   * room, so nobody holds a signal that has already aborted. */
  join(signal: AbortSignal) {
    if (signal.aborted || this.unwanted.signal.aborted) return;
    this.waiting++;
    const leave = () => {
      this.leaving.delete(leave);
      if (--this.waiting === 0) this.unwanted.abort(signal.reason);
    };
    this.leaving.set(leave, signal);
    signal.addEventListener("abort", leave, { once: true });
  }
  /** Once the work has settled: stops following its callers. */
  done() {
    for (const [leave, signal] of this.leaving)
      signal.removeEventListener("abort", leave);
    this.leaving.clear();
  }
}

/** Starts with `start`, making room whenever `room` gives the option. A
 * start the host refused at the limit before anyone waited on it is tried
 * again with room once someone does, unless that wait has already ended. */
export function withRoom(start: Start, room: () => MakeRoom): Start {
  return async (id, options) => {
    const wanted = room();
    if (wanted) return start(id, { ...options, makeRoom: wanted });
    try {
      return await start(id, options);
    } catch (error) {
      const joined = room();
      if (error !== PROCESS_LIMIT || !joined || joined.signal.aborted)
        throw error;
      return start(id, { ...options, makeRoom: joined });
    }
  };
}
