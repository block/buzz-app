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
import {
  type HeldRecovery,
  useReauthorizedRetry,
  useShownRecoveries,
} from "./RecoveryNotice";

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

/** A held session whose recovery the test replaces, as a reconnect does;
 * undefined while it is not connected. */
function heldSession(first: RelayRecovery | undefined) {
  let recovery = first;
  const listeners = new Set<() => void>();
  const held: HeldRecovery = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connected: () => recovery && { origin: "wss://a.example", recovery },
  };
  const replace = (next: RelayRecovery | undefined) =>
    act(() => {
      recovery = next;
      for (const listener of [...listeners]) listener();
    });
  return { held, replace, listeners };
}
const failing = () => {
  const source: RecoverySource = {
    status: () => "failed",
    subscribe: () => () => {},
    retry() {},
  };
  return createRecovery([source]);
};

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
  const recoveries = new Map([["a", heldSession(recovery).held]]);
  const { result } = renderHook(() =>
    useShownRecoveries({
      recoveries: () => recoveries,
      subscribe: () => () => {},
    }),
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

it("leaves out a session that is not connected, and follows each held session as it is replaced, added or dropped", async () => {
  vi.useFakeTimers();
  const [first, second, other] = [failing(), failing(), failing()];
  await act(() => vi.advanceTimersByTimeAsync(RECOVERY_NOTICE_DELAY_MS));
  const a = heldSession(undefined);
  const b = heldSession(other);
  let recoveries = new Map([["a", a.held]]);
  const listeners = new Set<() => void>();
  const hold = (next: typeof recoveries) =>
    act(() => {
      recoveries = next;
      for (const listener of [...listeners]) listener();
    });
  const { result, unmount } = renderHook(() =>
    useShownRecoveries({
      recoveries: () => recoveries,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
  );
  // Not connected yet: its connection state reports it.
  expect(result.current).toEqual([]);
  a.replace(first);
  expect(result.current.map((shown) => shown.recovery)).toEqual([first]);
  // Nor is a session that is reconnecting.
  a.replace(undefined);
  expect(result.current).toEqual([]);
  // A reconnect replaces the session, and with it the recovery.
  a.replace(second);
  expect(result.current.map((shown) => shown.recovery)).toEqual([second]);
  hold(new Map([...recoveries, ["b", b.held]]));
  expect(result.current.map((shown) => shown.id)).toEqual(["a", "b"]);
  hold(new Map([["b", b.held]]));
  expect(result.current.map((shown) => shown.id)).toEqual(["b"]);
  // A dropped session is no longer listened to, nor any after unmount.
  expect(a.listeners.size).toBe(0);
  unmount();
  expect(b.listeners.size + listeners.size).toBe(0);
  for (const recovery of [first, second, other]) recovery.dispose();
});
