// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ScheduledMessages } from "./ScheduledMessages";
import { useGroupHandles } from "./use-group-handles";
import type { ScheduledSend } from "../relay/scheduled-sends";
import { createRelaySession } from "../relay/session";
import type { RelaySession } from "../relay/session";

const id = "33333333-3333-4333-8333-333333333333";

function setup() {
  const ensure = vi.fn(async () => {});
  const snapshot = { status: "ready", groups: [{ id, handle: "design" }] };
  const owner = createRelaySession(null);
  const session = {
    ...owner.session,
    groupMentions: {
      available: true,
      snapshot: () => snapshot,
      subscribe: () => () => {},
      ensure,
    },
  } as unknown as RelaySession;
  return { ensure, session };
}

it("reads the groups for a message that names one, and for no other", () => {
  const { ensure, session } = setup();
  function Row({ groups }: { groups?: string[] }) {
    return <p>{useGroupHandles(session, groups)?.get(id) ?? "none"}</p>;
  }
  const view = render(<Row />);
  expect(ensure).not.toHaveBeenCalled();
  view.rerender(<Row groups={[id]} />);
  expect(ensure).toHaveBeenCalledOnce();
  expect(view.container.textContent).toBe("design");
});

it.each([true, false])(
  "reads the groups for a list with a scheduled group mention, ready for its edit: %s",
  (mentioned) => {
    const { ensure, session } = setup();
    const at = Math.floor(Date.now() / 1000) + 3600;
    const item: ScheduledSend = {
      id: "a".repeat(32),
      eventId: "e",
      createdAt: at - 3600,
      generation: 1,
      state: "pending",
      sendAt: at,
      channelId: "channel",
      message: {
        id: "m",
        pubkey: "p",
        created_at: at,
        kind: 9,
        tags: [["h", "channel"], ...(mentioned ? [["g", id]] : [])],
        content: "@design can you look",
      },
    };
    render(
      <ScheduledMessages
        session={session}
        items={[item]}
        scheduled={
          { limits: { accepting: true } } as unknown as NonNullable<
            RelaySession["scheduledSends"]
          >
        }
        unavailable={false}
        loading={false}
        empty=""
        notify={() => {}}
        edit={() => {}}
      />,
    );
    expect(ensure).toHaveBeenCalledTimes(mentioned ? 1 : 0);
  },
);
