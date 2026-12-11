import { expect, it, vi } from "vitest";
import {
  createDeviceSettings,
  type DeviceSetting,
  type SettingValue,
} from "./device-settings";

function fake(overrides: Partial<DeviceSetting> = {}) {
  let value: SettingValue = "one";
  const write = vi.fn((next: SettingValue) => {
    value = next;
  });
  const setting: DeviceSetting = {
    key: "example.choice",
    description: "A choice.",
    schema: { type: "string", enum: ["one", "two"] },
    read: () => ({ value }),
    write,
    subscribe: () => () => {},
    ...overrides,
  };
  return { setting, write };
}
const size: DeviceSetting = {
  key: "example.size",
  description: "A size.",
  schema: { type: "integer", minimum: 80, maximum: 200, multipleOf: 10 },
  read: () => ({ value: 100 }),
  write: () => {},
  subscribe: () => () => {},
};

it("lists and gets each setting with its live value and saved state", () => {
  const { setting } = fake({
    applies: "Next time.",
    read: () => ({ value: "two", unsaved: "Not saved." }),
  });
  const settings = createDeviceSettings([setting, size]);
  expect(settings.list().map(({ key }) => key)).toEqual([
    "example.choice",
    "example.size",
  ]);
  expect(settings.get("example.choice")).toEqual({
    key: "example.choice",
    description: "A choice.",
    schema: { type: "string", enum: ["one", "two"] },
    applies: "Next time.",
    value: "two",
    saved: false,
    problem: "Not saved.",
  });
  expect(settings.get("example.size")).toMatchObject({
    value: 100,
    saved: true,
  });
  expect(settings.get("example.size")).not.toHaveProperty("problem");
});

it("names the settings there are when a key is unknown", () => {
  const settings = createDeviceSettings([fake().setting, size]);
  for (const key of ["example.missing", 3, undefined, "EXAMPLE.CHOICE"])
    expect(() => settings.get(key)).toThrow(
      "Settings: example.choice, example.size.",
    );
});

it("refuses keys that are malformed or used twice", () => {
  for (const key of ["choice", "Example.choice", "example.", "example.a-b"])
    expect(() => createDeviceSettings([fake({ key }).setting])).toThrow(
      /unique key/,
    );
  expect(() => createDeviceSettings([fake().setting, fake().setting])).toThrow(
    /unique key/,
  );
});

it("takes only exact values, without aliases, trimming, case or clamping", () => {
  const { setting, write } = fake();
  let current: SettingValue = 100;
  const sized = vi.fn((next: SettingValue) => {
    current = next;
  });
  const settings = createDeviceSettings([
    setting,
    { ...size, read: () => ({ value: current }), write: sized },
  ]);
  for (const value of ["Two", "two ", "", 2, null, undefined, ["two"]])
    expect(() => settings.set("example.choice", value)).toThrow(
      'example.choice takes "one", "two"',
    );
  for (const value of [79, 85, 210, 1.5, Number.NaN, Infinity, "100", true])
    expect(() => settings.set("example.size", value)).toThrow(
      "an integer from 80 to 200 in steps of 10",
    );
  expect(() => settings.set("example.missing", "two")).toThrow(
    /No Buzz setting/,
  );
  const flag = createDeviceSettings([
    {
      key: "example.flag",
      description: "A flag.",
      schema: { type: "boolean" },
      read: () => ({ value: current === 200 }),
      write: (next) => {
        current = next ? 200 : 100;
      },
      subscribe: () => () => {},
    },
  ]);
  for (const value of ["true", "on", 1, 0, null])
    expect(() => flag.set("example.flag", value)).toThrow(
      "example.flag takes true or false",
    );
  expect(write).not.toHaveBeenCalled();
  expect(sized).not.toHaveBeenCalled();
  expect(flag.set("example.flag", true).value).toBe(true);
  for (const value of [80, 90, 200])
    expect(settings.set("example.size", value).value).toBe(value);
});

it("writes through the owner's setter and answers with what it reads back", () => {
  const { setting, write } = fake();
  const settings = createDeviceSettings([setting]);
  expect(settings.set("example.choice", "two")).toMatchObject({
    value: "two",
    saved: true,
  });
  expect(write).toHaveBeenCalledExactlyOnceWith("two");
  expect(settings.get("example.choice").value).toBe("two");
});

it("reports a write the owner did not take, and one it could not save", () => {
  const ignored = fake({ write: () => {} }).setting;
  expect(() => createDeviceSettings([ignored]).set(ignored.key, "two")).toThrow(
    'example.choice did not change: it is "one".',
  );
  let value: SettingValue = "one";
  let unsaved: string | null = null;
  const failing = fake({
    read: () => ({ value, unsaved }),
    write: (next) => {
      value = next;
      unsaved = "Storage is full.";
    },
  }).setting;
  expect(createDeviceSettings([failing]).set(failing.key, "two")).toMatchObject(
    {
      value: "two",
      saved: false,
      problem: "Storage is full.",
    },
  );
});

it("changes nothing once the setting's owner has stopped", () => {
  const { setting, write } = fake({ live: () => false });
  expect(() => createDeviceSettings([setting]).set(setting.key, "two")).toThrow(
    "Buzz is closing; the setting was not changed.",
  );
  expect(write).not.toHaveBeenCalled();
});

it("joins each owner's subscribe once and stops them all", () => {
  const listeners = new Set<(...args: unknown[]) => void>();
  const shared = vi.fn((listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const { setting } = fake({ subscribe: shared });
  const settings = createDeviceSettings([
    setting,
    { ...size, subscribe: shared },
  ]);
  const changed = vi.fn();
  const stop = settings.subscribe(changed);
  const again = settings.subscribe(changed);
  expect(shared).toHaveBeenCalledTimes(2);
  for (const listener of listeners) listener("from the owner");
  expect(changed).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenCalledWith();
  stop();
  again();
  expect(listeners.size).toBe(0);
});

it("reports a listener that throws and still calls the rest", () => {
  const listeners = new Set<() => void>();
  const settings = createDeviceSettings([
    fake({
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }).setting,
  ]);
  const failure = new Error("plugin listener");
  const reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  const after = vi.fn();
  settings.subscribe(() => {
    throw failure;
  });
  settings.subscribe(after);
  try {
    for (const listener of listeners) listener();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(reported).toHaveBeenCalledExactlyOnceWith(failure);
  expect(after).toHaveBeenCalledOnce();
});

it("can't be loosened or replaced by a caller", () => {
  const { setting, write } = fake();
  const settings = createDeviceSettings([setting]);
  const { schema } = settings.get("example.choice");
  expect(() => {
    if ("enum" in schema) (schema.enum as string[]).push("three");
  }).toThrow(TypeError);
  expect(() => settings.set("example.choice", "three")).toThrow(
    'example.choice takes "one", "two"',
  );
  expect(write).not.toHaveBeenCalled();
  expect(() => {
    (settings as { set: unknown }).set = () => {};
  }).toThrow(TypeError);
});

it("takes a date-time as an offset moment within its bounds and reads it back in UTC", () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-10T20:00:00Z") });
  // The person's zone, which errors give agents running elsewhere.
  vi.stubEnv("TZ", "America/Los_Angeles");
  try {
    let value: SettingValue = "";
    const write = vi.fn((next: SettingValue) => {
      value = next;
    });
    const settings = createDeviceSettings([
      {
        key: "example.until",
        description: "An end time.",
        schema: { type: "string", format: "date-time", maximumDays: 7 },
        read: () => ({ value }),
        write,
        subscribe: () => () => {},
      },
    ]);
    expect(settings.list()[0]).toMatchObject({
      schema: { type: "string", format: "date-time", maximumDays: 7 },
      value: "",
    });
    expect(
      settings.set("example.until", "2026-12-10T15:00:00.900-08:00").value,
    ).toBe("2026-12-10T23:00:00Z");
    expect(write).toHaveBeenLastCalledWith("2026-12-10T23:00:00Z");
    expect(settings.set("example.until", "").value).toBe("");
    for (const bad of [
      "2026-12-10T23:00:00", // no zone
      "2026-12-10T23:00Z", // no seconds
      "2026-12-10T19:59:59Z", // past
      "2026-12-17T20:00:01Z", // past the bound
      1796950000,
      null,
    ])
      expect(() => settings.set("example.until", bad)).toThrow(
        "after now (2026-12-10T20:00:00Z, which is 2026-12-10T12:00:00-08:00 on the person's clock) and no later than 2026-12-17T20:00:00Z",
      );
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

it("refuses a date-time whose calendar date or time doesn't exist", () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-10T20:00:00Z") });
  try {
    let value: SettingValue = "";
    const settings = createDeviceSettings([
      {
        key: "example.until",
        description: "An end time.",
        schema: { type: "string", format: "date-time", maximumDays: 366 },
        read: () => ({ value }),
        write: (next) => {
          value = next;
        },
        subscribe: () => () => {},
      },
    ]);
    for (const bad of [
      "2027-02-30T12:00:00Z",
      "2027-04-31T12:00:00Z",
      "2026-12-11T24:00:00Z",
      "2026-12-11T12:00:00+24:00",
    ])
      expect(() => settings.set("example.until", bad)).toThrow("takes");
    expect(settings.set("example.until", "2027-02-28T12:00:00Z").value).toBe(
      "2027-02-28T12:00:00Z",
    );
  } finally {
    vi.useRealTimers();
  }
});
