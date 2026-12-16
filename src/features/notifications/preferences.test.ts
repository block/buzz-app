import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CATEGORIES,
  allowsAlerts,
  createNotificationPreferences as createStore,
  isPaused,
  parsePreferences,
  pauseState,
} from "./preferences";
import { formatInstant } from "../../shared/device-settings";
import { notificationSettings } from "./settings";
import { DEFAULT_SOUND } from "./sound";

// The invariant every sequence in this file walks: whenever the snapshot
// shows a pause, known or unreadable, or the restore warning, no category
// may alert; and the agent's notifications.paused_until read agrees with
// the snapshot, showing an end time exactly while a known pause holds
// alerts. Every store here checks it at each state it publishes and at
// every snapshot a test reads.
function holds(store: ReturnType<typeof createStore>) {
  const { preferences, error } = store.snapshot();
  const pause = pauseState(preferences);
  const read = notificationSettings(store)
    .find(({ key }) => key === "notifications.paused_until")
    ?.read();
  expect(read).toEqual({
    value: pause.kind === "until" ? formatInstant(pause.until) : "",
    unsaved: error,
  });
  if (!isPaused(preferences) && !error?.includes("could not be restored"))
    return;
  for (const category of NOTIFICATION_CATEGORIES)
    expect(allowsAlerts(preferences, category)).toBe(false);
}
function createNotificationPreferences(
  ...args: Parameters<typeof createStore>
) {
  const store = createStore(...args);
  holds(store);
  store.subscribe(() => holds(store));
  return {
    ...store,
    snapshot() {
      holds(store);
      return store.snapshot();
    },
  };
}

const stored = {
  enabled: true,
  notifyWhileViewing: false,
  sound: true,
  categories: { mention: true, direct: true, thread: false },
};

it("values saved before per-category sounds restore with the defaults", () => {
  expect(parsePreferences(stored).sounds).toEqual(
    DEFAULT_NOTIFICATION_PREFERENCES.sounds,
  );
});

it.each([
  { mention: "ping", direct: "unison", thread: "doop", agent: "doodone" },
  {
    mention: "silent",
    direct: "silent",
    thread: "silent",
    agent: "silent",
  },
])("saved sound choices round-trip: %j", (sounds) => {
  expect(
    parsePreferences(JSON.parse(JSON.stringify({ ...stored, sounds }))).sounds,
  ).toEqual(sounds);
});

it.each([["ping"], [null], [[]]])(
  "a sounds value that is not an object rejects the payload: %j",
  (sounds) => {
    expect(() => parsePreferences({ ...stored, sounds })).toThrow(
      "Invalid notification sounds",
    );
  },
);

it("a sound name this build lacks falls back to the default for its category only", () => {
  // "klaxon" stands in for a name a newer build bundles and this one does not
  // (what a #2877 build writes as "buzz"); it must never join SOUND_NAMES.
  const { sounds } = parsePreferences({
    ...stored,
    sounds: { mention: "klaxon", direct: 7, thread: null, agent: "doodone" },
  });
  expect(sounds).toEqual({
    mention: DEFAULT_SOUND,
    direct: DEFAULT_SOUND,
    thread: DEFAULT_SOUND,
    agent: "doodone",
  });
  expect(Object.isFrozen(sounds)).toBe(true);
});

it("restore keeps alerts on for an unknown sound name and leaves storage untouched", () => {
  const viewer = "a".repeat(64);
  const key = `buzz-notification-preferences.v1:${viewer}`;
  // Every category saved under a name this build lacks, as a #2877 build
  // writes its "buzz" default; "klaxon" must never join SOUND_NAMES.
  const saved = JSON.stringify({
    ...stored,
    sounds: {
      mention: "klaxon",
      direct: "klaxon",
      thread: "klaxon",
      agent: "klaxon",
    },
  });
  const store = new Map([[key, saved]]);
  const setItem = vi.fn((k: string, v: string) => void store.set(k, v));
  const host = {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Window;
  const service = createNotificationPreferences(host);
  service.selectViewer(viewer);
  expect(service.snapshot()).toEqual({
    preferences: { ...stored, sounds: DEFAULT_NOTIFICATION_PREFERENCES.sounds },
    error: null,
  });
  expect(setItem).not.toHaveBeenCalled();
  expect(store.get(key)).toBe(saved);
  // Retry saving rewrites only keys with unsaved changes; a real change
  // saves the choices as this build reads them.
  expect(service.update({})).toBe(true);
  expect(store.get(key)).toBe(saved);
  expect(service.update({ sound: stored.sound })).toBe(true);
  expect(JSON.parse(store.get(key) ?? "")).toEqual({
    ...stored,
    sounds: DEFAULT_NOTIFICATION_PREFERENCES.sounds,
  });
  service.dispose();
});

it("the automatic permission request is claimed once per device, and never without working storage", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  const host = (localStorage: Partial<Storage>) =>
    ({
      localStorage,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as Window;
  const first = createNotificationPreferences(host(storage));
  first.selectViewer("a".repeat(64));
  expect(first.claimAutomaticRequest()).toBe(true);
  expect(first.claimAutomaticRequest()).toBe(false);
  first.selectViewer("b".repeat(64));
  expect(first.claimAutomaticRequest()).toBe(false);
  // One device-wide key, apart from each account's saved choices.
  expect([...store.keys()]).toEqual(["buzz-notification-permission-asked.v1"]);
  expect(
    createNotificationPreferences(host(storage)).claimAutomaticRequest(),
  ).toBe(false);
  const throws = () => {
    throw new Error("disk");
  };
  for (const broken of [
    { getItem: throws, setItem: storage.setItem },
    { getItem: () => null, setItem: throws },
  ])
    expect(
      createNotificationPreferences(host(broken)).claimAutomaticRequest(),
    ).toBe(false);
  expect(createNotificationPreferences(undefined).claimAutomaticRequest()).toBe(
    false,
  );
});

it("a pause is kept apart from the choices, so other windows and older builds can't end it early", () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z") });
  try {
    const viewer = "a".repeat(64);
    const store = new Map<string, string>();
    // One device's storage shared by two windows whose storage events lag.
    const host = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Window;
    const at = (time: string) => Date.parse(`2026-12-10T${time}:00Z`) / 1000;
    const first = createNotificationPreferences(host);
    const second = createNotificationPreferences(host);
    first.selectViewer(viewer);
    second.selectViewer(viewer);
    first.pause(at("12:30"));
    second.reload();
    // The first window extends it; the old end passes in the second before
    // it hears. The second rereads the key at its end and holds on to the
    // extension, and an end writes nothing, so the extension stays saved.
    first.pause(at("13:00"));
    vi.advanceTimersByTime(31 * 60_000);
    expect(second.snapshot().preferences.pausedUntil).toBe(at("13:00"));
    expect(store.get(`buzz-notification-pause.v1:${viewer}`)).toBe(
      String(at("13:00")),
    );
    // At the real end nothing is written either: the first window turns
    // alerts off, unheard by the second, and that stays.
    first.update({ enabled: false });
    first.dispose();
    vi.advanceTimersByTime(30 * 60_000);
    expect(second.snapshot().preferences).not.toHaveProperty("pausedUntil");
    const later = createNotificationPreferences(host);
    later.selectViewer(viewer);
    expect(later.snapshot().preferences).toMatchObject({ enabled: false });
    expect(later.snapshot().preferences).not.toHaveProperty("pausedUntil");
    later.dispose();
    // A build without pausing rewrites the choices; the pause outlives it.
    const key = `buzz-notification-preferences.v1:${viewer}`;
    second.pause(at("14:00"));
    store.set(
      key,
      JSON.stringify({ ...JSON.parse(store.get(key) ?? ""), sound: false }),
    );
    second.reload();
    expect(second.snapshot().preferences).toMatchObject({
      sound: false,
      pausedUntil: at("14:00"),
    });
    second.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it("Retry saving saves a Resume that storage refused, so the pause doesn't come back", () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z") });
  try {
    const viewer = "a".repeat(64);
    const store = new Map<string, string>();
    let broken = false;
    const guard = () => {
      if (broken) throw new Error("disk");
    };
    const host = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          guard();
          store.set(k, v);
        },
        removeItem: (k: string) => {
          guard();
          store.delete(k);
        },
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Window;
    const preferences = createNotificationPreferences(host);
    preferences.selectViewer(viewer);
    preferences.pause(Date.parse("2026-12-10T15:00:00Z") / 1000);
    broken = true;
    expect(preferences.resume()).toBe(false);
    expect(preferences.snapshot().error).toContain("could not be saved");
    broken = false;
    expect(preferences.update({})).toBe(true);
    preferences.dispose();
    const reopened = createNotificationPreferences(host);
    reopened.selectViewer(viewer);
    expect(reopened.snapshot().preferences).not.toHaveProperty("pausedUntil");
    reopened.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["before", "after"])(
  "a Resume storage refused and another window's alerts-off both survive, with that change arriving %s Retry saving",
  (arrives) => {
    vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z") });
    try {
      const viewer = "a".repeat(64);
      const store = new Map<string, string>();
      let broken = false;
      const guard = () => {
        if (broken) throw new Error("disk");
      };
      const localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          guard();
          store.set(k, v);
        },
        removeItem: (k: string) => {
          guard();
          store.delete(k);
        },
      };
      const open = () => {
        const heard: ((event: StorageEvent) => void)[] = [];
        const host = {
          localStorage,
          addEventListener: (type: string, listener: () => void) =>
            type === "storage" && heard.push(listener),
          removeEventListener() {},
        } as unknown as Window;
        const preferences = createNotificationPreferences(host);
        preferences.selectViewer(viewer);
        return { preferences, heard };
      };
      const first = open();
      const second = open();
      second.preferences.pause(Date.parse("2026-12-10T15:00:00Z") / 1000);
      broken = true;
      expect(second.preferences.resume()).toBe(false);
      broken = false;
      expect(first.preferences.update({ enabled: false })).toBe(true);
      const deliver = () => {
        const event = {
          key: `buzz-notification-preferences.v1:${viewer}`,
          storageArea: localStorage,
        } as unknown as StorageEvent;
        for (const listener of second.heard) listener(event);
      };
      if (arrives === "before") {
        deliver();
        // The choices refresh; the unsaved Resume and its warning stay.
        expect(second.preferences.snapshot().preferences.enabled).toBe(false);
        expect(second.preferences.snapshot().preferences).not.toHaveProperty(
          "pausedUntil",
        );
        expect(second.preferences.snapshot().error).toContain(
          "could not be saved",
        );
      }
      // Retry saving writes only the pause key, never the stale choices.
      expect(second.preferences.update({})).toBe(true);
      if (arrives === "after") deliver();
      expect(second.preferences.snapshot()).toMatchObject({
        preferences: { enabled: false },
        error: null,
      });
      first.preferences.dispose();
      second.preferences.dispose();
      const reopened = open().preferences;
      expect(reopened.snapshot().preferences.enabled).toBe(false);
      expect(reopened.snapshot().preferences).not.toHaveProperty("pausedUntil");
      reopened.dispose();
    } finally {
      vi.useRealTimers();
    }
  },
);

describe("a key that can't be read is unknown, never a default", () => {
  const viewer = "a".repeat(64);
  const pauseKey = `buzz-notification-pause.v1:${viewer}`;
  function storage() {
    const store = new Map<string, string>();
    let unreadable: (key: string) => boolean = () => false;
    const host = {
      localStorage: {
        getItem: (k: string) => {
          if (unreadable(k)) throw new Error("disk");
          return store.get(k) ?? null;
        },
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Window;
    const open = () => {
      const preferences = createNotificationPreferences(host);
      preferences.selectViewer(viewer);
      return preferences;
    };
    return {
      open,
      fail: (which: (key: string) => boolean) => (unreadable = which),
    };
  }
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const until = Date.parse("2026-12-10T15:00:00Z") / 1000;

  it("an unreadable pause holds alerts with the reload warning until it reads", () => {
    const { open, fail } = storage();
    open().pause(until);
    fail((key) => key === pauseKey);
    const other = open();
    expect(allowsAlerts(other.snapshot().preferences, "mention")).toBe(false);
    expect(other.snapshot().error).toContain("could not be restored");
    // Retry saving reads it again; nothing was written meanwhile.
    expect(other.update({})).toBe(false);
    fail(() => false);
    expect(other.update({})).toBe(true);
    expect(other.snapshot().preferences.pausedUntil).toBe(until);
    vi.setSystemTime(Date.parse("2026-12-10T16:00:00Z"));
    expect(allowsAlerts(other.snapshot().preferences, "mention")).toBe(true);
    other.dispose();
  });

  it("a pause ending in a window that can't read it never erases another window's extension", () => {
    const { open, fail } = storage();
    const first = open();
    first.pause(Date.parse("2026-12-10T13:00:00Z") / 1000);
    const second = open();
    // The first window extends the pause; the second hasn't heard.
    first.pause(until);
    fail((key) => key === pauseKey);
    vi.advanceTimersByTime(61 * 60_000);
    // The old end passed in the second window, which reread the key, couldn't,
    // and so holds alerts as unknown. It wrote nothing.
    expect(second.snapshot().preferences.pauseUnreadable).toBe(true);
    expect(allowsAlerts(second.snapshot().preferences, "mention")).toBe(false);
    fail(() => false);
    const fresh = open();
    expect(fresh.snapshot().preferences.pausedUntil).toBe(until);
    expect(allowsAlerts(fresh.snapshot().preferences, "mention")).toBe(false);
    second.reload();
    expect(second.snapshot().preferences.pausedUntil).toBe(until);
    for (const each of [first, second, fresh]) each.dispose();
  });

  it("Retry after an unreadable reopen rereads and keeps every saved choice", () => {
    const { open, fail } = storage();
    const first = open();
    first.update({ sound: false });
    first.pause(until);
    first.dispose();
    fail(() => true);
    const reopened = open();
    expect(reopened.snapshot().preferences.enabled).toBe(false);
    fail(() => false);
    expect(reopened.update({})).toBe(true);
    expect(reopened.snapshot().preferences).toMatchObject({
      enabled: true,
      sound: false,
      pausedUntil: until,
    });
    reopened.dispose();
    expect(open().snapshot().preferences).toMatchObject({
      enabled: true,
      sound: false,
      pausedUntil: until,
    });
  });
});

it("a pause another window sets, arriving while this window can't read it after its own pause ended, holds alerts", () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-10T12:00:00Z") });
  try {
    const viewer = "a".repeat(64);
    const pauseKey = `buzz-notification-pause.v1:${viewer}`;
    const store = new Map<string, string>();
    let unreadable = false;
    const localStorage = {
      getItem: (k: string) => {
        if (unreadable && k === pauseKey) throw new Error("disk");
        return store.get(k) ?? null;
      },
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const open = () => {
      const heard: ((event: StorageEvent) => void)[] = [];
      const host = {
        localStorage,
        addEventListener: (type: string, listener: () => void) =>
          type === "storage" && heard.push(listener),
        removeEventListener() {},
      } as unknown as Window;
      const preferences = createNotificationPreferences(host);
      preferences.selectViewer(viewer);
      return { preferences, heard };
    };
    const first = open();
    const second = open();
    second.preferences.pause(Date.parse("2026-12-10T13:00:00Z") / 1000);
    vi.advanceTimersByTime(61 * 60_000);
    first.preferences.pause(Date.parse("2026-12-10T15:00:00Z") / 1000);
    unreadable = true;
    for (const listener of second.heard)
      listener({
        key: pauseKey,
        storageArea: localStorage,
      } as unknown as StorageEvent);
    const { preferences, error } = second.preferences.snapshot();
    expect(error).toContain("could not be restored");
    expect(allowsAlerts(preferences, "mention")).toBe(false);
    first.preferences.dispose();
    second.preferences.dispose();
  } finally {
    vi.useRealTimers();
  }
});
