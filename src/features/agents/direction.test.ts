import { expect, it } from "vitest";
import { createDirections } from "./direction";
import { sharedFiles } from "./test-fakes";

const agent = "a".repeat(64);
const [ada, bob] = ["b".repeat(64), "c".repeat(64)];

it("lets only those both values name direct an agent until a change is saved", async () => {
  const { open } = sharedFiles();
  await createDirections(open()).save(agent, { agents: [ada] });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const directions = createDirections(open(held));
  expect(directions.of(agent)).toEqual({ agents: [ada] });
  const swapped = directions.save(agent, { agents: [bob] });
  expect(directions.of(agent)).toEqual({ agents: [] });
  release();
  await swapped;
  expect(directions.of(agent)).toEqual({ agents: [bob] });
  const off = directions.save(agent, undefined);
  expect(directions.of(agent)).toEqual({ agents: [bob] });
  await off;
  expect(directions.of(agent)).toBeUndefined();
  expect(createDirections(open()).of(agent)).toBeUndefined();
});

it("goes by the last value known when a read fails", async () => {
  const { disk, open } = sharedFiles();
  const store = open();
  let broken = false;
  const fails = async () => {
    throw new Error("The disk is busy");
  };
  const directions = createDirections({
    ...store,
    read: (key) => (broken ? fails() : store.read(key)),
    set: (key, value) => (broken ? fails() : store.set(key, value)),
  });
  // Off stays off, and on stays on.
  await directions.read(agent);
  broken = true;
  await directions.read(agent);
  expect(directions.of(agent)).toBeUndefined();
  broken = false;
  await directions.save(agent, { agents: [ada] });
  broken = true;
  await directions.read(agent);
  expect(directions.of(agent)).toEqual({ agents: [ada] });
  // A save that fails too may have landed: only those both values name.
  await expect(directions.save(agent, undefined)).rejects.toThrow("busy");
  expect(directions.of(agent)).toEqual({ agents: [ada] });
  await expect(directions.save(agent, { agents: [bob] })).rejects.toThrow(
    "busy",
  );
  expect(directions.of(agent)).toEqual({ agents: [] });
  // A saved value that makes no sense still leaves only the owner.
  broken = false;
  await directions.read(agent);
  expect(directions.of(agent)).toEqual({ agents: [ada] });
  for (const key of disk.keys()) disk.set(key, "{");
  await directions.read(agent);
  expect(directions.of(agent)).toEqual({ agents: [] });
});
