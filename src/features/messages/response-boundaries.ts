import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
} from "react";

export type RegisterResponseBoundary = (messageId: string) => () => void;

export const ResponseOwner = createContext<
  | {
      messageId: string;
      authorId: string;
      register: RegisterResponseBoundary | undefined;
      keepMounted: (() => () => void) | undefined;
    }
  | undefined
>(undefined);

/** A response by another speaker ends the group at the message it follows. */
export function useResponseSpeakers(entries: readonly { agent: string }[]) {
  const { messageId, authorId, register, keepMounted } =
    useContext(ResponseOwner) ?? {};
  const foreign = entries.some((entry) => entry.agent !== authorId);
  useLayoutEffect(() => {
    if (!messageId || !foreign || !register) return;
    // Evicting the request would remove the follow-up's byline. That height
    // change can bring the request back into range and repeat indefinitely.
    const release = keepMounted?.();
    const unregister = register(messageId);
    return () => {
      unregister();
      release?.();
    };
  }, [messageId, foreign, register, keepMounted]);
}

/** Count each response separately so removing one cannot hide another. */
export function useResponseBoundaries() {
  const [boundaries, setBoundaries] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const register = useCallback((messageId: string) => {
    const change = (delta: number) => {
      setBoundaries((current) => {
        const next = new Map(current);
        const count = (current.get(messageId) ?? 0) + delta;
        if (count) next.set(messageId, count);
        else next.delete(messageId);
        return next;
      });
    };
    change(1);
    return () => change(-1);
  }, []);
  return { boundaries, register };
}
