import { Context } from "@deepseek-ai/cordis";
import { expect, it, vi } from "vitest";
import { issuedOwner } from "../../plugins/provenance";
import type { RelaySnapshot } from "../relay/service";
import { confirmSentOnce } from "./confirm-sent-once";

it("withholds the confirmed ID when channel access ends during readback", async () => {
  const owner = issuedOwner({ id: "example.reports", revision: "release" });
  const input = {
    operationId: "825ebdaf-c6ec-4024-b5d0-391c9ad2bf6e",
    channelId: "7fe01c29-2508-4562-b47f-97d8e7a1efcf",
    author: "a".repeat(64),
  };
  const eventId = "b".repeat(64);
  let joined = true;
  const session = {
    channels: {
      list: () => ({
        status: "ready",
        channels: joined ? [{ id: input.channelId }] : [],
      }),
    },
  } as unknown as RelaySnapshot["session"];
  const snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    origin: "wss://example.org",
    viewer: "c".repeat(64),
    session,
  };
  const root = new Context();
  const ctx = root.extend({
    pluginOwner: owner,
    pluginStatus: { isActive: () => true, subscribe: () => () => {} },
    relay: {
      snapshot: () => snapshot,
      subscribe: () => () => {},
      retry: () => {},
      tryAgain: async () => {},
      disconnect: () => {},
      clearCache: async () => {},
    },
  });

  await expect(
    confirmSentOnce(ctx, async () => eventId, input),
  ).resolves.toEqual({
    status: "confirmed",
    eventId,
  });
  const result = confirmSentOnce(
    ctx,
    async () => {
      joined = false;
      return eventId;
    },
    input,
  );
  await expect(result).resolves.toEqual({ status: "unconfirmed" });
  joined = true;
  const lookalike = ctx.extend({ pluginOwner: { ...owner } });
  const nativeRead = vi.fn(async () => eventId);
  await expect(confirmSentOnce(lookalike, nativeRead, input)).resolves.toEqual({
    status: "unconfirmed",
  });
  expect(nativeRead).not.toHaveBeenCalled();
});
