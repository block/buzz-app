import { expect, it, vi } from "vitest";
import type { RelayEvent } from "./events";
import { createProfileDirectory } from "./profile-directory";
import { selectProfiles } from "./profile-selection";
import { unsignedProfiles } from "./testing";

it("notifies a selection only when one of its own profiles changes", () => {
  const directory = createProfileDirectory({ read: async () => [] });
  const [mine, ...others] = unsignedProfiles(4, "S") as [
    RelayEvent,
    ...RelayEvent[],
  ];
  const selection = selectProfiles(directory.queries, [
    mine.pubkey,
    mine.pubkey,
  ]);
  const listener = vi.fn();
  const stop = selection.subscribe(listener);
  directory.accept(others.slice(1));
  expect(listener).not.toHaveBeenCalled();
  directory.accept([mine]);
  expect(listener).toHaveBeenCalledTimes(1);
  const resolved = selection.snapshot();
  expect(resolved.get(mine.pubkey)?.name).toBe("S0");
  // Unrelated updates change the directory snapshot while keeping the
  // projected map identity and staying quiet, even with duplicate ids.
  const directoryBefore = directory.queries.snapshot();
  directory.accept(others.slice(0, 1));
  expect(directory.queries.snapshot()).not.toBe(directoryBefore);
  expect(selection.snapshot()).toBe(resolved);
  expect(listener).toHaveBeenCalledTimes(1);
  stop();
  directory.dispose();
});
