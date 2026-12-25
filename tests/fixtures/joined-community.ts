// A second community the fixture's viewer has joined: a real relay session
// with one channel holding one message that links elsewhere can name.
import { docsFixture } from "../../src/bundled/docs/testing";
import type {
  RelayData,
  RelaySnapshot,
} from "../../src/features/relay/service";
import { type keypair, message } from "../../src/features/relay/testing";

export async function joinedCommunity(
  viewer: ReturnType<typeof keypair>,
  content: string,
) {
  const community = await docsFixture({
    live: true,
    community: { origin: "https://secondary.example", viewer },
  });
  const channelId = "22222222-2222-4222-8222-222222222222";
  community.channels.set(channelId, {
    id: channelId,
    name: "secondary-plans",
    creator: community.carl.pubkey,
    labels: [],
    type: "stream",
    roles: {
      [community.carl.pubkey]: "owner",
      [viewer.pubkey]: "member",
    },
    created: 1_790_000_000,
    updated: 1_790_000_000,
  });
  const found = message(community.carl, channelId, content, 1_790_000_100);
  community.accepted.push(found);
  await community.session.channels.resolve?.([channelId], {
    consistency: "strong",
  });
  const snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    viewer: viewer.pubkey,
    scope: community.session.scope,
    origin: community.origin,
    session: community.session,
  };
  const relay: RelayData = {
    snapshot: () => snapshot,
    subscribe: () => () => {},
    retry() {},
    tryAgain() {},
    disconnect() {},
    clearCache: () => community.owner.clearCache(),
  };
  return {
    origin: community.origin,
    channelId,
    messageId: found.id,
    relay,
    /** A Markdown link to the message, naming `origin` as its community. */
    link: (label: string, origin = community.origin) =>
      `[${label}](buzz://message?channel=${channelId}&id=${found.id}&relay=${encodeURIComponent(origin)})`,
    dispose: () => community.dispose(),
  };
}
