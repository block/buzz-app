import { afterEach, assert, expect, it, vi } from "vitest";
import { createTelemetryEmitter } from "./emitter";
import type {
  LivePhaseEvent,
  RequestEvent,
  UiTimingEvent,
} from "./operational-events";
import {
  httpOutcome,
  requestFailure,
  requestOperation,
  startRequest,
} from "./requests";
import { createChannelTiming } from "./ui";

type OperationalTopics = {
  requests: RequestEvent;
  livePhase: LivePhaseEvent;
  ui: UiTimingEvent;
};

const info = {
  community: "https://relay.example.org",
  operation: "query",
  priority: "foreground",
} as const;

function required<T>(value: T | undefined): T {
  assert.exists(value);
  return value;
}

afterEach(() => vi.restoreAllMocks());

it("does not start request or UI observations for excluded communities", () => {
  const emitter = createTelemetryEmitter<OperationalTopics>();
  const listener = vi.fn();
  const options = { communities: [info.community] };
  emitter.subscribe("requests", listener, options);
  emitter.subscribe("ui", listener, options);
  emitter.subscribe("livePhase", listener, options);

  const now = vi.spyOn(performance, "now");
  expect(
    startRequest(
      { ...info, community: "https://external.example.org" },
      emitter,
    ),
  ).toBeUndefined();
  const timing = createChannelTiming(emitter);
  const owner = {};
  timing.intent(owner, "a", "https://external.example.org", new Event("click"));
  expect(timing.isPending(owner, "a")).toBe(false);
  expect(
    emitter.capture("livePhase", "https://external.example.org"),
  ).toBeUndefined();
  expect(now).not.toHaveBeenCalled();

  required(startRequest(info, emitter)).finish("ok", 128);
  expect(listener).toHaveBeenCalledOnce();
  expect(listener.mock.calls[0]?.[0]).toMatchObject({
    version: 1,
    type: "request",
    community: info.community,
    operation: "query",
    priority: "foreground",
    outcome: "ok",
    bytes: 128,
  });
});

it("classifies HTTP status, failures, and sanitized request operations", () => {
  expect(httpOutcome(200)).toBe("ok");
  expect(httpOutcome(404)).toBe("network");
  expect(httpOutcome(429)).toBe("rate_limited");
  expect(httpOutcome(503)).toBe("http_5xx");

  const abort = new Error("cancelled");
  abort.name = "AbortError";
  const timeout = new Error("slow");
  timeout.name = "TimeoutError";
  expect(requestFailure(abort)).toBe("aborted");
  expect(requestFailure(timeout)).toBe("timeout");
  expect(requestFailure(new Error("offline"))).toBe("network");

  expect(requestOperation("/profiles/search")).toBe("search");
  expect(requestOperation("/query")).toBe("query");
  expect(requestOperation("/events")).toBe("publish");
  expect(requestOperation("/upload")).toBe("media");
  expect(requestOperation("/unknown")).toBe("other");
});

it("records click and keyboard channel-open UI timings only once visible", () => {
  const emitter = createTelemetryEmitter<OperationalTopics>();
  const events: UiTimingEvent[] = [];
  emitter.subscribe("ui", (event) => events.push(event), {
    communities: [info.community],
  });
  const timing = createChannelTiming(emitter);
  const owner = {};

  timing.intent(owner, "alpha", info.community, new Event("click"));
  expect(timing.isPending(owner, "alpha")).toBe(true);
  // Rows not visible yet -> keeps waiting.
  timing.visible(owner, "alpha", () => false, "ok");
  expect(events).toHaveLength(0);
  expect(timing.isPending(owner, "alpha")).toBe(true);

  timing.visible(owner, "alpha", () => true, "ok");
  expect(timing.isPending(owner, "alpha")).toBe(false);
  expect(events).toEqual([
    expect.objectContaining({
      version: 1,
      type: "uiTiming",
      community: info.community,
      operation: "channel_open_to_visible_rows",
      outcome: "ok",
    }),
  ]);
});
