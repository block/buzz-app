import { Service, type Context } from "@deepseek-ai/cordis";
import type { TelemetryTopics, TraceContextProvider } from "./events";
import {
  telemetryEmitter,
  type TelemetryEmitter,
  type TelemetrySubscriptionOptions,
} from "./emitter";
export type { TelemetrySubscriptionOptions } from "./emitter";

export type Telemetry = Readonly<{
  /** Older preview hosts without this flag do not enforce community filters. */
  communityScopes: true;
  subscribe<K extends keyof TelemetryTopics>(
    topic: K,
    listener: (event: TelemetryTopics[K]) => void,
    options?: TelemetrySubscriptionOptions,
  ): () => void;
  registerTraceContextProvider(provider: TraceContextProvider): () => void;
}>;
declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Optional on older hosts. All registrations belong to the calling scope. */
    telemetry?: Telemetry;
  }
}
export class TelemetryService extends Service implements Telemetry {
  readonly communityScopes = true;
  constructor(
    ctx: Context,
    private readonly emitter: TelemetryEmitter = telemetryEmitter,
  ) {
    super(ctx, "telemetry");
  }
  subscribe<K extends keyof TelemetryTopics>(
    topic: K,
    listener: (event: TelemetryTopics[K]) => void,
    options?: TelemetrySubscriptionOptions,
  ) {
    return this.ctx.effect(() =>
      this.emitter.subscribe(topic, listener, options),
    );
  }
  registerTraceContextProvider(provider: TraceContextProvider) {
    return this.ctx.effect(() =>
      this.emitter.registerTraceContextProvider(provider),
    );
  }
}
