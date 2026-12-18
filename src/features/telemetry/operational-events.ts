/** Operational telemetry payloads contain no message or query content. */
export type RequestOperation =
  | "query"
  | "search"
  | "publish"
  | "auth"
  | "media"
  | "other";

export type RequestInfo = Readonly<{
  community: string;
  operation: RequestOperation;
  priority: "foreground" | "background";
}>;

export type RequestOutcome =
  | "ok"
  | "timeout"
  | "rate_limited"
  | "http_5xx"
  | "aborted"
  | "network";

export type RequestEvent = RequestInfo &
  Readonly<{
    version: 1;
    type: "request";
    durationMs: number;
    /** Response bytes when known; zero when unavailable. Never inferred from JS string length. */
    bytes: number;
    outcome: RequestOutcome;
  }>;

export type LivePhaseEvent = Readonly<{
  version: 1;
  type: "livePhase";
  community: string;
  kind: "connect" | "reconnect";
  /** Connect attempt to AUTH acknowledgement. */
  authMs: number;
  /** AUTH acknowledgement to the initial routes settling. */
  coverageMs: number;
  routes: number;
  routeErrors: number;
}>;

export type UiTimingEvent = Readonly<{
  version: 1;
  type: "uiTiming";
  community: string;
  operation: "channel_open_to_visible_rows";
  trigger: "click" | "keyboard";
  durationMs: number;
  outcome: "ok" | "empty" | "error";
}>;

declare module "./events" {
  interface TelemetryTopics {
    requests: RequestEvent;
    livePhase: LivePhaseEvent;
    ui: UiTimingEvent;
  }
}
