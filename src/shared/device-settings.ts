// Buzz preferences on this device that agents can read and change. Each is
// defined by the feature that owns it and changes
// only through that feature's own setter, so the UI, storage and every window
// see the change as if the owner had made it.

export type SettingValue = string | number | boolean;
/** A moment between now and `maximumDays` from now, or `""` for none. It is
 * set as RFC 3339 with seconds and a `Z` or `±hh:mm` offset, and always reads
 * back in UTC to the second, such as `"2026-12-10T23:00:00Z"`. */
export type DateTimeSchema = Readonly<{
  type: "string";
  format: "date-time";
  maximumDays: number;
}>;
/** The exact values a setting takes: no aliases, case folding or clamping. */
export type SettingSchema =
  | Readonly<{ type: "string"; enum: readonly string[] }>
  | DateTimeSchema
  | Readonly<{ type: "boolean" }>
  | Readonly<{
      type: "integer";
      minimum: number;
      maximum: number;
      multipleOf: number;
    }>;
export type DeviceSetting<K extends string = string> = Readonly<{
  /** Stable, `area.name`. */
  key: K;
  description: string;
  schema: SettingSchema;
  /** When a change takes effect, if not at once. */
  applies?: string;
  /** The live value, and why it is not saved on this device when it isn't. */
  read(): Readonly<{ value: SettingValue; unsaved?: string | null }>;
  /** Applies and saves `value`, which the schema has already admitted (a
   * date-time in its UTC reading form). Throws, having changed nothing, to
   * refuse a write the owner can't take now. */
  write(value: SettingValue): void;
  /** False once its owner has stopped, when a write would change nothing. */
  live?(): boolean;
  /** Calls `listener` after the value changes, from anywhere: this registry,
   * the setting's own controls, or another window. Returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
}>;
export type SettingState<K extends string = string> = Readonly<{
  key: K;
  description: string;
  schema: SettingSchema;
  applies?: string;
  value: SettingValue;
  saved: boolean;
  problem?: string;
}>;
export type DeviceSettings<K extends string = string> = Readonly<{
  list: () => SettingState<K>[];
  /** Calls `listener`, with no arguments, when any setting may have
   * changed; read the new values with `list` or `get`. Each call is its own
   * subscription, and a listener that throws is reported without stopping
   * the others. Returns an unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  get: (key: unknown) => SettingState<K>;
  /** Sets `key` to `value` when it is exactly one of its values and reads
   * it back; throws otherwise, having changed nothing. Synchronous, so a
   * check just before it holds until it returns. */
  set: (key: unknown, value: unknown) => SettingState<K>;
}>;

const KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const DAY_MS = 86_400_000;
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/;

export const isDateTime = (schema: SettingSchema): schema is DateTimeSchema =>
  "format" in schema && schema.format === "date-time";

/** Whole Unix seconds of an RFC 3339 time with an offset, else undefined. */
export function parseInstant(text: unknown): number | undefined {
  const match = typeof text === "string" ? RFC3339.exec(text) : null;
  if (!match) return undefined;
  // Date.parse rolls February 30 into March: take only fields that exist.
  const [
    year = 0,
    month = 0,
    day = 0,
    hour = 0,
    minute = 0,
    second = 0,
    offsetHour = 0,
    offsetMinute = 0,
  ] = match.slice(1).map((field) => Number(field ?? 0));
  const fields = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    fields.getUTCFullYear() !== year ||
    fields.getUTCMonth() !== month - 1 ||
    fields.getUTCDate() !== day ||
    fields.getUTCHours() !== hour ||
    fields.getUTCMinutes() !== minute ||
    fields.getUTCSeconds() !== second ||
    offsetHour > 23 ||
    offsetMinute > 59
  )
    return undefined;
  const ms = Date.parse(text as string);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

/** `ms` as RFC 3339 in this device's zone, with its offset: the person's
 * own clock, which an agent running elsewhere can't otherwise know. */
export function formatLocalInstant(ms: number) {
  const date = new Date(Math.floor(ms / 1000) * 1000);
  const offset = -date.getTimezoneOffset();
  const pad = (value: number) => String(Math.abs(value)).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${offset < 0 ? "-" : "+"}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

/** How a date-time setting reads: UTC to the second. */
export const formatInstant = (seconds: number) =>
  new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

// A copy no caller can change, so `get(key).schema` can't loosen what `set`
// admits.
const frozen = (schema: SettingSchema): SettingSchema =>
  Object.freeze(
    schema.type === "string" && !isDateTime(schema)
      ? { ...schema, enum: Object.freeze([...schema.enum]) }
      : { ...schema },
  );

/** `value` as the setting stores it when `schema` admits it, else undefined. */
function admit(
  schema: SettingSchema,
  value: unknown,
  now: number,
): SettingValue | undefined {
  if (isDateTime(schema)) {
    if (value === "") return "";
    const seconds = parseInstant(value);
    return seconds !== undefined &&
      seconds * 1000 > now &&
      seconds * 1000 <= now + schema.maximumDays * DAY_MS
      ? formatInstant(seconds)
      : undefined;
  }
  const ok =
    schema.type === "string"
      ? typeof value === "string" && schema.enum.includes(value)
      : schema.type === "boolean"
        ? typeof value === "boolean"
        : typeof value === "number" &&
          Number.isInteger(value) &&
          value >= schema.minimum &&
          value <= schema.maximum &&
          (value - schema.minimum) % schema.multipleOf === 0;
  return ok ? (value as SettingValue) : undefined;
}

function allowed(schema: SettingSchema, now: number) {
  if (isDateTime(schema)) {
    const latest = Math.floor((now + schema.maximumDays * DAY_MS) / 1000);
    return `"" for none, or a time with seconds and a Z or ±hh:mm offset, such as "2026-12-10T15:00:00-08:00", after now (${formatInstant(Math.floor(now / 1000))}, which is ${formatLocalInstant(now)} on the person's clock) and no later than ${formatInstant(latest)}`;
  }
  return schema.type === "string"
    ? schema.enum.map((option) => JSON.stringify(option)).join(", ")
    : schema.type === "boolean"
      ? "true or false"
      : `an integer from ${schema.minimum} to ${schema.maximum} in steps of ${schema.multipleOf}`;
}

type Entry<K extends string = string> = Readonly<{
  definition: DeviceSetting<K>;
  schema: SettingSchema;
}>;

export function createDeviceSettings<const K extends string>(
  definitions: readonly DeviceSetting<K>[],
): DeviceSettings<K> {
  const byKey = new Map<string, Entry<K>>();
  for (const definition of definitions) {
    if (!KEY.test(definition.key) || byKey.has(definition.key))
      throw new Error(`Device setting ${definition.key} needs a unique key`);
    byKey.set(definition.key, {
      definition,
      schema: frozen(definition.schema),
    });
  }
  // Settings that share an owner share its subscribe: join each once.
  const sources = [
    ...new Set(
      [...byKey.values()].map(({ definition }) => definition.subscribe),
    ),
  ];
  const state = ({ definition, schema }: Entry<K>): SettingState<K> => {
    const { value, unsaved } = definition.read();
    return {
      key: definition.key,
      description: definition.description,
      schema,
      ...(definition.applies ? { applies: definition.applies } : {}),
      value,
      saved: !unsaved,
      ...(unsaved ? { problem: unsaved } : {}),
    };
  };
  const find = (key: unknown) => {
    const entry = typeof key === "string" ? byKey.get(key) : undefined;
    if (!entry)
      throw new Error(
        `No Buzz setting ${JSON.stringify(key)}. Settings: ${[...byKey.keys()].join(", ")}.`,
      );
    return entry;
  };
  // Frozen: plugins and agents share this one object.
  return Object.freeze({
    list: () => [...byKey.values()].map(state),
    subscribe(listener: () => void): () => void {
      if (typeof listener !== "function")
        throw new TypeError("subscribe takes a function");
      const call = () => {
        try {
          listener();
        } catch (error) {
          (globalThis.reportError ?? console.error)(error);
        }
      };
      const stops = sources.map((subscribe) => subscribe(call));
      return () => {
        for (const stop of stops.splice(0)) stop();
      };
    },
    get: (key: unknown) => state(find(key)),
    set(key: unknown, value: unknown): SettingState<K> {
      const entry = find(key);
      const { definition, schema } = entry;
      const now = Date.now();
      const admitted = admit(schema, value, now);
      if (admitted === undefined)
        throw new Error(
          `${definition.key} takes ${allowed(schema, now)}, not ${JSON.stringify(value)}.`,
        );
      if (definition.live?.() === false)
        throw new Error("Buzz is closing; the setting was not changed.");
      definition.write(admitted);
      const after = state(entry);
      if (after.value !== admitted)
        throw new Error(
          `${definition.key} did not change: it is ${JSON.stringify(after.value)}.`,
        );
      return after;
    },
  });
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Buzz's device settings to plugins: `list`, `get`, `set` and
     * `subscribe`. `set` throws unless the manifest declares
     * `host.deviceSettingWrites`. Read with `ctx.reflect.get("deviceSettings")`
     * so older hosts return `undefined`. */
    deviceSettings?: DeviceSettings;
  }
}
