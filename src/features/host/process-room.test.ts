import { describe, expect, it, vi } from "vitest";
import { RoomWanted, withRoom } from "./process-room";
import { PROCESS_LIMIT, type HostProcess } from "./service";

describe("RoomWanted", () => {
  it("makes room while anyone who joined still waits", () => {
    const wanted = new RoomWanted();
    expect(wanted.makeRoom).toBeUndefined();
    const first = new AbortController();
    const second = new AbortController();
    wanted.join(first.signal);
    wanted.join(second.signal);
    const room = wanted.makeRoom;
    expect(room?.signal.aborted).toBe(false);
    first.abort();
    expect(room?.signal.aborted).toBe(false);
    second.abort(new Error("last"));
    expect(room?.signal.reason).toEqual(new Error("last"));
    expect(wanted.makeRoom).toBeUndefined();
  });

  it("adds no room once everyone has left", () => {
    const wanted = new RoomWanted();
    const first = new AbortController();
    wanted.join(first.signal);
    first.abort();
    wanted.join(new AbortController().signal);
    expect(wanted.makeRoom).toBeUndefined();
  });

  it("ignores a caller that has already stopped waiting", () => {
    const wanted = new RoomWanted();
    const stopped = new AbortController();
    stopped.abort();
    wanted.join(stopped.signal);
    expect(wanted.makeRoom).toBeUndefined();
  });

  it("stops following its callers once done", () => {
    const wanted = new RoomWanted();
    const caller = new AbortController();
    wanted.join(caller.signal);
    const room = wanted.makeRoom;
    wanted.done();
    caller.abort();
    expect(room?.signal.aborted).toBe(false);
  });
});

describe("withRoom", () => {
  const process = {} as HostProcess;
  const room = { signal: new AbortController().signal };

  it("makes room while someone waits", async () => {
    const start = vi.fn(async () => process);
    await withRoom(start, () => room)("goose", { cwd: "/" });
    expect(start).toHaveBeenCalledWith("goose", { cwd: "/", makeRoom: room });
  });

  it("starts plainly while nobody waits", async () => {
    const start = vi.fn(async () => process);
    await withRoom(start, () => undefined)("goose");
    expect(start).toHaveBeenCalledWith("goose", undefined);
  });

  it("retries a refused start with room once someone waits", async () => {
    let wanted: typeof room | undefined;
    const start = vi
      .fn()
      .mockImplementationOnce(async () => {
        wanted = room;
        throw PROCESS_LIMIT;
      })
      .mockResolvedValueOnce(process);
    await expect(withRoom(start, () => wanted)("goose")).resolves.toBe(process);
    expect(start).toHaveBeenLastCalledWith("goose", { makeRoom: room });
  });

  it.each([
    ["nobody waits", undefined, PROCESS_LIMIT],
    ["the wait has ended", { signal: AbortSignal.abort() }, PROCESS_LIMIT],
    ["the start failed otherwise", room, new Error("spawn failed")],
  ])("rethrows when %s", async (_, joined, error) => {
    let wanted: typeof joined;
    const start = vi.fn(async () => {
      wanted = joined;
      throw error;
    });
    await expect(withRoom(start, () => wanted)("goose")).rejects.toBe(error);
    expect(start).toHaveBeenCalledTimes(1);
  });
});
