// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ComposerSession } from "./composer-session";
import { useArchivedKeys } from "./use-mention-archives";

it("reads archived keys without rendering for each read's status", () => {
  const listeners = new Set<() => void>();
  const archived = Object.freeze(["a".repeat(64)]);
  let snapshot: { status: string; archived: readonly string[] } = {
    status: "idle",
    archived: Object.freeze([]),
  };
  const publish = (next: typeof snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const ensure = vi.fn(async () => {});
  const session = {
    archives: {
      snapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ensure,
    },
  } as unknown as ComposerSession;
  let renders = 0;
  const { result } = renderHook(() => {
    renders++;
    return useArchivedKeys(session, true);
  });
  expect(ensure).toHaveBeenCalledWith({ background: true });
  act(() => publish({ status: "loading", archived: snapshot.archived }));
  act(() => publish({ status: "ready", archived }));
  expect(result.current).toBe(archived);
  const settled = renders;
  act(() => publish({ status: "loading", archived }));
  act(() => publish({ status: "ready", archived }));
  expect(renders).toBe(settled);
  act(() => publish({ status: "idle", archived }));
  expect(ensure).toHaveBeenCalledTimes(2);
});
