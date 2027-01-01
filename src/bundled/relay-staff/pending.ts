import type { CommandDto } from "../../features/relay-staff/contract";

/**
 * The commands known to wait for approval, for one signer, admin host and
 * relay. Every command-list read and command write updates it as it lands,
 * whichever screen sent it, so it outlives the screens.
 *
 * Reads are numbered when sent. A successful list replaces the record unless
 * a newer list already did, but keeps a command accepted after the list was
 * sent and leaves out one decided after it was sent: an older answer never
 * undoes newer evidence. A failed read changes nothing.
 */
export function createPending() {
  let commands: ReadonlyMap<string, CommandDto> = new Map();
  let sent = 0;
  let applied = 0;
  /** The last read sent before each command was accepted or decided. */
  const accepted = new Map<string, number>();
  const decided = new Map<string, number>();
  const listeners = new Set<() => void>();
  const set = (next: ReadonlyMap<string, CommandDto>) => {
    commands = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    commands: () => commands,
    /** Numbers a list read as it is sent. */
    send: () => ++sent,
    listed(read: number, list: CommandDto[]) {
      if (read < applied) return;
      applied = read;
      const next = new Map(
        list
          .filter((command) => (decided.get(command.id) ?? 0) < read)
          .map((command) => [command.id, command]),
      );
      for (const [id, at] of accepted) {
        const command = commands.get(id);
        if (at >= read && command && !next.has(id)) next.set(id, command);
      }
      set(next);
    },
    /** A proposal the relay answered as pending. */
    proposed(command: CommandDto) {
      if (decided.has(command.id)) return;
      accepted.set(command.id, sent);
      set(new Map(commands).set(command.id, command));
    },
    /** An approval or cancellation the relay confirmed. */
    decided(id: string) {
      decided.set(id, sent);
      accepted.delete(id);
      const next = new Map(commands);
      next.delete(id);
      set(next);
    },
  };
}
export type Pending = ReturnType<typeof createPending>;
