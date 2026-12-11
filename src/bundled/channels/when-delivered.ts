import type { Outbox } from "../../features/relay/outbox";

/** Calls `settled` once the outbox stops sending `id`: true when the relay
 * took it, false when it failed or its outcome is unknown. Returns a cancel. */
export function whenDelivered(
  outbox: Pick<Outbox, "snapshot" | "subscribe"> | undefined,
  id: string,
  settled: (delivered: boolean) => void,
): () => void {
  if (!outbox) {
    settled(true);
    return () => {};
  }
  let done = false;
  const check = () => {
    if (done) return;
    const item = outbox.snapshot().find((entry) => entry.event.id === id);
    if (item?.delivery === "sending") return;
    done = true;
    unsubscribe();
    settled(!item || item.delivery === "accepted" || item.delivery === "seen");
  };
  const unsubscribe = outbox.subscribe(check);
  check();
  return () => {
    done = true;
    unsubscribe();
  };
}
