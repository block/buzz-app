// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReadError } from "./errors";
import {
  createRecovery,
  RECOVERY_NOTICE_DELAY_MS,
  type RecoverySource,
  type RecoveryStatus,
  type RelayRecovery,
} from "./recovery";
import { useReauthorizedRetry, useShownRecoveries } from "./RecoveryNotice";
import type { RelayData, RelaySnapshot } from "./service";
import type { RelaySession } from "./session";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const REFUSED = new Error("Federated sign-in is required");

function mount() {
  const recovery = createRecovery([]);
  const retry = vi.fn();
  const { result } = renderHook(() => useReauthorizedRetry(recovery, retry));
  const signIn = () => act(() => recovery.retryAll());
  return { recovery, retry, hook: result.current, signIn };
}

it("retries once a sign-in refusal of a read sent before sign-in", () => {
  const t = mount();
  const failed = t.hook.begin();
  act(() => failed(REFUSED));
  expect(t.retry).not.toHaveBeenCalled();
  t.signIn();
  t.signIn();
  expect(t.retry).toHaveBeenCalledTimes(1);
});

it("retries a refusal that lands after sign-in from a read sent before it", () => {
  const t = mount();
  const failed = t.hook.begin();
  t.signIn();
  act(() => failed(REFUSED));
  expect(t.retry).toHaveBeenCalledTimes(1);
});

it("leaves a read begun after sign-in alone when it is refused", () => {
  const t = mount();
  t.signIn();
  const failed = t.hook.begin();
  act(() => failed(REFUSED));
  expect(t.retry).not.toHaveBeenCalled();
});

it("does not retry failures sign-in cannot clear", () => {
  const t = mount();
  for (const problem of [
    new Error("not-found"),
    new Error("Permission denied"),
    new ReadError("invalid-response", "Relay response exceeds the read budget"),
  ]) {
    const failed = t.hook.begin();
    act(() => failed(problem));
  }
  t.signIn();
  expect(t.retry).not.toHaveBeenCalled();
});

it("does not spend a sign-in that landed while healthy on a later failure", () => {
  const t = mount();
  t.signIn();
  const failed = t.hook.begin();
  act(() => failed(new Error("not-found")));
  const refused = t.hook.begin();
  act(() => refused(REFUSED));
  expect(t.retry).not.toHaveBeenCalled();
});

/** A relay whose snapshot the test replaces, as a reconnect does. */
function heldRelay(first: Partial<RelaySnapshot>) {
  let snapshot = first;
  const listeners = new Set<() => void>();
  const relay: RelayData = {
    snapshot: () => snapshot as RelaySnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry() {},
    tryAgain() {},
    disconnect() {},
    clearCache: async () => {},
  };
  const replace = (next: Partial<RelaySnapshot>) =>
    act(() => {
      snapshot = next;
      for (const listener of [...listeners]) listener();
    });
  return { relay, replace, listeners };
}
const failing = () => {
  const source: RecoverySource = {
    status: () => "failed",
    subscribe: () => () => {},
    retry() {},
  };
  return createRecovery([source]);
};
const sessionWith = (recovery: RelayRecovery) => ({ recovery }) as RelaySession;

it("lists a community once its recovery has lasted the notice delay, until it settles", async () => {
  vi.useFakeTimers();
  let status: RecoveryStatus = "settled";
  const listeners = new Set<() => void>();
  const source: RecoverySource = {
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry() {},
  };
  const set = (next: RecoveryStatus) =>
    act(() => {
      status = next;
      for (const listener of [...listeners]) listener();
    });
  const recovery = createRecovery([source]);
  const held = heldRelay({
    status: "ready",
    origin: "wss://a.example",
    session: sessionWith(recovery),
  });
  const relays = new Map([["a", held.relay]]);
  const { result } = renderHook(() =>
    useShownRecoveries({ relays: () => relays, subscribe: () => () => {} }),
  );
  set("failed");
  // A wake from sleep or a short outage stays silent for 30 seconds.
  expect(RECOVERY_NOTICE_DELAY_MS).toBe(30_000);
  await act(() => vi.advanceTimersByTimeAsync(RECOVERY_NOTICE_DELAY_MS - 1));
  expect(result.current).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(result.current).toEqual([
    { id: "a", origin: "wss://a.example", recovery },
  ]);
  // A retry in flight keeps it listed; only settling clears it.
  const listed = result.current;
  set("busy");
  expect(result.current).toBe(listed);
  set("settled");
  expect(result.current).toEqual([]);
  recovery.dispose();
});

it("leaves out a cached session, and follows each held session as it is replaced, added or dropped", async () => {
  vi.useFakeTimers();
  const [first, second, other] = [failing(), failing(), failing()];
  await act(() => vi.advanceTimersByTimeAsync(RECOVERY_NOTICE_DELAY_MS));
  const a = heldRelay({
    status: "ready",
    cached: true,
    session: sessionWith(first),
  });
  const b = heldRelay({ status: "ready", session: sessionWith(other) });
  let relays = new Map([["a", a.relay]]);
  const listeners = new Set<() => void>();
  const hold = (next: typeof relays) =>
    act(() => {
      relays = next;
      for (const listener of [...listeners]) listener();
    });
  const { result, unmount } = renderHook(() =>
    useShownRecoveries({
      relays: () => relays,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
  );
  // A saved snapshot has not connected: its connection state reports it.
  expect(result.current).toEqual([]);
  a.replace({ status: "ready", session: sessionWith(first) });
  expect(result.current.map((shown) => shown.recovery)).toEqual([first]);
  // Nor has a session that is reconnecting, whatever its last recovery said.
  a.replace({ status: "connecting", session: sessionWith(first) });
  expect(result.current).toEqual([]);
  // A reconnect replaces the session, and with it the recovery.
  a.replace({ status: "ready", session: sessionWith(second) });
  expect(result.current.map((shown) => shown.recovery)).toEqual([second]);
  hold(new Map([...relays, ["b", b.relay]]));
  expect(result.current.map((shown) => shown.id)).toEqual(["a", "b"]);
  hold(new Map([["b", b.relay]]));
  expect(result.current.map((shown) => shown.id)).toEqual(["b"]);
  // A dropped session is no longer listened to, nor any after unmount.
  expect(a.listeners.size).toBe(0);
  unmount();
  expect(b.listeners.size + listeners.size).toBe(0);
  for (const recovery of [first, second, other]) recovery.dispose();
});
