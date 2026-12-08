import { expect, it } from "vitest";
import { createAgentAccessPreference } from "./image-preference";

const storage = (failWrites = false) => {
  const values = new Map<string, string>();
  return {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (failWrites) throw new Error("quota");
        values.set(key, value);
      },
    },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Window & typeof globalThis;
};

it("lets Bestie read your docs until you turn it off, and turns off when it can't save", () => {
  const host = storage();
  const preference = createAgentAccessPreference(host);
  expect(preference.snapshot().on).toBe(true);
  preference.set(false);
  expect(createAgentAccessPreference(host).snapshot().on).toBe(false);

  const failing = createAgentAccessPreference(storage(true));
  expect(failing.set(true)).toBe(false);
  expect(failing.snapshot()).toMatchObject({
    on: false,
    error: expect.any(String),
  });
});
