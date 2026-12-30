import { forwardClipboard } from "./forward-clipboard";
import { splitPartition } from "../relay/partition";
import { forwardBody, forwardTag } from "../relay/forwarded-message";
// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { stubAvatarBrowserApis } from "../agents/avatar-testing";
stubAvatarBrowserApis();
import { composerDOMFixture } from "./composer-testing";

composerDOMFixture();
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type RefObject, useState } from "react";
import { useMediaReview } from "../conversation/Conversation";
import type { EventTemplate } from "nostr-tools";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { LiveCallbacks } from "../relay/live";
import type { ReadFilter, RelayEvent } from "../relay/events";
import { readJournal, type ReadJournal } from "../relay/read-state-storage";
import {
  decodeReadState,
  signReadState,
  // @ts-expect-error Test the production Node codec with disposable identities.
} from "../../../browser-host/read-state.mjs";
import { createRelaySession } from "../relay/session";
import { channelTyping } from "../relay/use-channel-typing";
import {
  keypair,
  message,
  metadata,
  roster,
  signed,
  threadWindowQuery,
} from "../relay/testing";
import { MediaReviewViewer } from "./MediaReviewViewer";
import { mediaGroupKey, setMediaCollapsed } from "./collapsed-media";
import { ThreadPanel } from "./ThreadPanel";
import { ClaimMainDraft, HeldReplies, ReplyHold } from "./reply-hold";
import { setReplyTarget, threadDraftKey } from "./reply-target";
import { LinkThreadTabContext } from "../conversation/LinkLabelContext";
import type { ConversationExtensions } from "../conversation/contracts";

const owners: ReturnType<typeof createRelaySession>[] = [];

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const owner of owners.splice(0)) owner.dispose();
  localStorage.clear();
});

type MediaKind = "image" | "video";
type ReviewFixtureOptions = {
  kind: MediaKind;
  trackReads?: boolean;
  solo?: boolean;
  forwardSource?: boolean;
  typingAgent?: ReturnType<typeof keypair>;
  openComments?: boolean;
  replies?: (
    viewer: ReturnType<typeof keypair>,
    root: RelayEvent,
  ) => readonly RelayEvent[];
  extraRootTags?: readonly string[][];
  fromThread?: boolean | "inline";
  /** The thread stays mounted under the viewer, as in the app. */
  beneath?: boolean;
  /** The thread is a workspace's main reader, whose `composerDefault` is the
   * typing agent. */
  workspaceAgent?: boolean;
  /** Extra channel metadata, such as a DM's type. */
  channelTags?: string[][];
  attachmentInReply?: boolean;
  inBranch?: boolean;
  openThreadTab?: () => boolean;
  openLink?: (url: string) => boolean;
  media?: (url: string) => string | undefined;
  /** Opens inside a page workspace that holds replies. */
  held?: boolean;
  extensions?: ConversationExtensions;
  restoreFocus?: RefObject<HTMLElement | null>;
  live?: boolean;
  failQuery?: () => boolean;
};

function mime(kind: MediaKind) {
  return kind === "video" ? "video/mp4" : "image/png";
}

async function setupReview({
  kind,
  trackReads = false,
  solo = false,
  forwardSource = false,
  typingAgent,
  openComments = true,
  replies: buildReplies = () => [],
  extraRootTags = [],
  fromThread = false,
  beneath = false,
  workspaceAgent = false,
  channelTags = [],
  attachmentInReply = false,
  inBranch = false,
  openThreadTab,
  openLink,
  media = (url) => url,
  held = false,
  extensions,
  restoreFocus,
  live = false,
  failQuery,
}: ReviewFixtureOptions) {
  // The DOM emulator has no playback engine; keep native playback calls observable.
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  // jsdom has no layout observer; threads and forwarded cards use one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const viewer = keypair();
  const relay = keypair();
  const attachment = {
    url: `https://fixture.test/${kind}.${kind === "video" ? "mp4" : "png"}`,
    kind,
  };
  const root = message(viewer, "one", `${kind} root`, 1, [
    ...(attachmentInReply
      ? []
      : [["imeta", `url ${attachment.url}`, `m ${mime(kind)}`]]),
    ...extraRootTags,
  ]);
  const branch = inBranch
    ? message(viewer, "one", "Review topic", 2, [["e", root.id, "", "reply"]])
    : undefined;
  const attachmentOwner = attachmentInReply
    ? message(viewer, "one", "Video attached inside a reply", 3, [
        ...(branch ? [["e", root.id, "", "root"]] : []),
        ["e", branch?.id ?? root.id, "", "reply"],
        ["imeta", `url ${attachment.url}`, `m ${mime(kind)}`],
      ])
    : root;
  const replies = [
    ...(branch ? [branch] : []),
    ...(attachmentInReply ? [attachmentOwner] : []),
    ...buildReplies(viewer, root),
  ];
  const sign = vi.fn(async (template: EventTemplate) =>
    signed(viewer, template),
  );
  const publish = vi.fn(async (_event: RelayEvent) => {});
  const source = message(viewer, "private-source", "Private forward source", 1);
  const events = [
    ...(typingAgent
      ? [
          signed(viewer, {
            kind: 30177,
            content: JSON.stringify({ name: "Comment agent" }),
            tags: [["d", typingAgent.pubkey]],
            created_at: 1,
          }),
        ]
      : []),
    ...(forwardSource ? [source] : []),
    root,
    ...replies,
    ...(typingAgent
      ? [
          signed(typingAgent, {
            kind: 0,
            content: JSON.stringify({ name: "Comment agent", is_agent: true }),
            tags: [],
            created_at: 1,
          }),
        ]
      : []),
  ];
  let journal: ReadJournal | undefined;
  let traffic: LiveCallbacks | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: "https://relay.example",
      media,
      writer: { sign, publish },
      ...(trackReads && {
        readState: {
          decode: async (events) => decodeReadState(events, viewer.secret),
          sign: async (intent) => signReadState(intent, viewer.secret),
          publish: async () => {},
        },
      }),
      ...(live
        ? {
            subscribe(callbacks) {
              traffic = callbacks;
              return { update() {}, retry() {}, dispose() {} };
            },
          }
        : {}),
      async query(filters) {
        if (failQuery?.()) throw new Error("thread offline");
        const window = threadWindowQuery(
          { relay, scope: "https://relay.example", viewer: viewer.pubkey },
          filters,
          events,
        );
        if (window) return window;
        return filters.flatMap((filter) => {
          if (filter.kinds?.includes(30177))
            return events.filter((event) => event.kind === 30177);
          if (filter.kinds?.includes(0))
            return events.filter((event) => event.kind === 0);
          if (filter.kinds?.includes(39002) || filter.kinds?.includes(39000))
            return [
              roster(relay, "one", [
                viewer.pubkey,
                ...(typingAgent ? [typingAgent.pubkey] : []),
              ]),
              metadata(
                relay,
                "one",
                "One",
                undefined,
                solo
                  ? [
                      ["t", "stream"],
                      ["t", "buzz.solo"],
                    ]
                  : channelTags,
              ),
              ...(forwardSource
                ? [
                    roster(relay, "private-source", [viewer.pubkey]),
                    metadata(
                      relay,
                      "private-source",
                      "Private source",
                      1_700_000_000,
                      [["private"]],
                    ),
                  ]
                : []),
            ].filter((event) => filter.kinds?.includes(event.kind));
          if (filter.ids)
            return events.filter((event) => filter.ids?.includes(event.id));
          return [];
        });
      },
    },
    {
      outboxStorage: { load: () => [], save: () => {} },
      ...(trackReads && {
        readStateFloor: () => 0,
        readStateStorage: {
          capture: async () => structuredClone(journal),
          async update(change) {
            journal = readJournal(change(journal), viewer.pubkey);
            return journal;
          },
          close() {},
        },
        readPublisherLock: async (_signal, work) => work(),
      }),
    },
  );
  owners.push(owner);
  await owner.session.read([
    { kinds: [39002, 39000], "#d": ["one"], limit: 10 },
  ]);
  if (trackReads) await owner.session.unread.ensure();
  const user = userEvent.setup();
  const openReview = vi.fn();
  function Harness() {
    const media = useMediaReview();
    const [direct, setDirect] = useState(!fromThread);
    const review =
      media.review ??
      (direct
        ? {
            attachment,
            messageId: attachmentOwner.id,
            initialTime: 72,
            close: () => setDirect(false),
          }
        : undefined);
    const viewerPane = review && (
      <MediaReviewViewer
        {...review}
        extensions={extensions}
        session={owner.session}
        scope={`review-${kind}`}
        channelId="one"
        channelName="One"
        {...(restoreFocus ? { restoreFocus } : {})}
        onOpenLink={openLink ?? (() => false)}
      />
    );
    const threadPane = (!review || beneath) && (
      <ThreadPanel
        session={owner.session}
        scope={`review-${kind}`}
        channelId="one"
        channelName="One"
        messageId={branch?.id ?? root.id}
        subthreadId={branch?.id}
        sourceThreadId={branch ? root.id : undefined}
        close={() => {}}
        onOpenLink={() => false}
        {...(fromThread === "inline"
          ? {}
          : {
              onOpenMediaReview: (...args) => {
                openReview(...args.slice(0, 4));
                media.open(...args);
              },
            })}
      />
    );
    return (
      <>
        {threadPane}
        {viewerPane}
      </>
    );
  }
  const tree = (key: number) => (
    <LinkThreadTabContext value={openThreadTab}>
      {held ? (
        <ReplyHold
          id="review-task"
          target="one"
          held
          session={owner.session}
          channelId="one"
        >
          <HeldReplies>
            <ClaimMainDraft>
              <Harness key={key} />
            </ClaimMainDraft>
          </HeldReplies>
        </ReplyHold>
      ) : typingAgent && workspaceAgent ? (
        <ReplyHold
          id="review-task"
          target="one"
          held={false}
          session={owner.session}
          channelId="one"
          composerDefault={typingAgent.pubkey}
        >
          <HeldReplies>
            <Harness key={key} />
          </HeldReplies>
        </ReplyHold>
      ) : (
        <Harness key={key} />
      )}
    </LinkThreadTabContext>
  );
  const view = render(tree(0));
  const reopenThread = () => view.rerender(tree(1));
  if (openComments && !fromThread)
    fireEvent.click(screen.getByRole("button", { name: "Show thread" }));
  return {
    owner,
    async receive(event: RelayEvent) {
      events.push(event);
      await owner.session.read([{ ids: [event.id], limit: 1 }]);
    },
    readThrough: () => journal?.state.frontiers[`thread:${root.id}`],
    branch,
    publish,
    root,
    sign,
    user,
    attachmentOwner,
    openReview,
    source,
    reopenThread,
    attachment,
    reconnect: () => traffic?.established(["one"]),
  };
}

function deferredRead() {
  let resolve!: (events: RelayEvent[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<RelayEvent[]>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it("keeps a draft through a failed reconnect and resumes new replies", async () => {
  const viewer = keypair(),
    relay = keypair(),
    peer = keypair();
  const now = Math.floor(Date.now() / 1000);
  const attachment = {
    kind: "image" as const,
    url: "https://fixture.test/reconnect.png",
  };
  const root = message(viewer, "one", "Photo", now - 10, [
    ["imeta", `url ${attachment.url}`, "m image/png"],
  ]);
  const reply = message(viewer, "one", "Before", now - 5, [
    ["e", root.id, "", "reply"],
  ]);
  const events = [root, reply];
  let traffic!: LiveCallbacks;
  let offline = false;
  const scope = "https://relay.example";
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    scope,
    media: (url) => url,
    writer: { sign: async (t) => signed(viewer, t), publish: async () => {} },
    async query(filters) {
      if (offline) throw new TypeError("offline");
      return (
        threadWindowQuery(
          { relay, scope, viewer: viewer.pubkey },
          filters,
          events,
        ) ?? events.filter((e) => filters.some((f) => f.ids?.includes(e.id)))
      );
    },
    subscribe(callbacks) {
      traffic = callbacks;
      return { update() {}, retry() {}, dispose() {} };
    },
  });
  owners.push(owner);
  traffic.receive([
    roster(relay, "one", [viewer.pubkey, peer.pubkey], 10),
    metadata(relay, "one", "One"),
  ]);
  traffic.state({ status: "connected", routes: [] });
  render(
    <MediaReviewViewer
      session={owner.session}
      channelId="one"
      channelName="One"
      scope={scope}
      messageId={root.id}
      attachment={attachment}
      initialTime={0}
      close={() => {}}
      onOpenLink={() => false}
    />,
  );
  const draft = await screen.findByRole("textbox", { name: "Reply to thread" });
  await userEvent.type(draft, "In progress");
  offline = true;
  vi.useFakeTimers();
  // Use the longest quiet retries so the first read has failed and the
  // session's first recovery attempt is still pending at 7.5 seconds.
  const jitter = vi.spyOn(Math, "random").mockReturnValue(0.99999);
  try {
    await act(async () => {
      traffic.established("one");
      await vi.advanceTimersByTimeAsync(7500);
    });
    expect(draft).toBeInTheDocument();
    expect(draft).toHaveTextContent("In progress");
    expect(screen.getByText("Before")).toBeVisible();
    events.push(
      message(peer, "one", "After", now, [
        ["e", root.id, "", "reply"],
        ["imeta", "url https://fixture.test/new.png", "m image/png"],
      ]),
    );
    offline = false;
    // Let React commit the recovered snapshot and schedule reader frames
    // before discarding the fake clock.
    for (
      let elapsed = 0;
      elapsed < 10000 && !screen.queryByText("After");
      elapsed += 500
    ) {
      await act(() => vi.advanceTimersByTimeAsync(500));
    }
    expect(screen.getByText("After")).toBeVisible();
  } finally {
    jitter.mockRestore();
    vi.useRealTimers();
  }
  expect(draft).toBeInTheDocument();
  expect(draft).toHaveTextContent("In progress");
  await act(async () => traffic.receive([roster(relay, "one", [], 11)]));
  expect(screen.queryByRole("img", { name: "Attachment preview" })).toBeNull();
  expect(draft).not.toBeInTheDocument();
});

it.each([true, false])(
  "checks deep video ancestry across pages (inside the selected subthread: %s)",
  async (inside) => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const viewer = keypair();
    const relay = keypair();
    const root = message(viewer, "one", "Thread", 1);
    const branch = message(viewer, "one", "Topic", 2, [
      ["e", root.id, "", "reply"],
    ]);
    const events = [root, branch];
    let parent = inside ? branch : root;
    for (let i = 0; i < 5; i++) {
      parent = message(viewer, "one", "Parent", i + 3, [
        ["e", root.id, "", "root"],
        ["e", parent.id, "", "reply"],
      ]);
      events.push(parent);
    }
    const url = "https://fixture.test/video.mp4";
    const video = message(viewer, "one", "Clip", 8, [
      ["e", root.id, "", "root"],
      ["e", parent.id, "", "reply"],
      ["imeta", `url ${url}`, "m video/mp4"],
    ]);
    events.push(video);
    for (let i = 0; i < 60; i++)
      events.push(
        message(viewer, "one", "Newer", i + 9, [["e", root.id, "", "reply"]]),
      );
    let traffic!: LiveCallbacks;
    const owner = createRelaySession({
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: "https://relay.example",
      media: (url) => url,
      async query(filters) {
        return (
          threadWindowQuery(
            { relay, scope: "https://relay.example", viewer: viewer.pubkey },
            filters,
            events,
          ) ??
          events.filter((event) =>
            filters.some((filter) => filter.ids?.includes(event.id)),
          )
        );
      },
      subscribe(callbacks) {
        traffic = callbacks;
        return { update() {}, retry() {}, dispose() {} };
      },
    });
    owners.push(owner);
    traffic.receive([roster(relay, "one", [viewer.pubkey], 10)]);
    render(
      <MediaReviewViewer
        attachment={{ kind: "video", url }}
        session={owner.session}
        scope="deep"
        channelId="one"
        channelName="One"
        messageId={video.id}
        branch={{ subthreadId: branch.id, sourceThreadId: root.id }}
        initialTime={0}
        hasComments
        close={() => {}}
        onOpenLink={() => false}
      />,
    );
    if (inside) {
      expect(
        await screen.findByRole("checkbox", {
          name: "Comment at current frame",
        }),
      ).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    } else {
      expect(
        await screen.findByRole("button", { name: "Retry" }),
      ).toBeVisible();
      expect(document.querySelector("video")).toBeNull();
    }
  },
);

it.each([
  { firstKind: "image", outcome: "ready" },
  { firstKind: "video", outcome: "ready" },
  { firstKind: "image", outcome: "missing" },
  { firstKind: "image", outcome: "removed" },
] as const)(
  "preserves six-item $firstKind gallery through thread failure (outcome=$outcome)",
  async ({ firstKind, outcome }) => {
    const viewer = keypair();
    const relay = keypair();
    let traffic!: LiveCallbacks;
    const attachments = Array.from({ length: 6 }, (_, index) => ({
      kind: index === 0 || index === 5 ? firstKind : ("image" as const),
      url: `https://fixture.test/item-${index}.${(index === 0 || index === 5) && firstKind === "video" ? "mp4" : "png"}`,
    }));
    const root = message(
      viewer,
      "one",
      "Six attachments",
      1,
      attachments.map((item) => [
        "imeta",
        `url ${item.url}`,
        `m ${mime(item.kind)}`,
      ]),
    );
    let gate: ReturnType<typeof deferredRead> | undefined;
    let events = [root];
    const query = vi.fn(async (filters: readonly ReadFilter[]) => {
      const held = gate ? await gate.promise : events;
      return (
        threadWindowQuery(
          { relay, scope: "https://relay.example", viewer: viewer.pubkey },
          filters,
          held,
        ) ?? held
      );
    });
    const owner = createRelaySession({
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: "https://relay.example",
      media: (url) => url,
      query,
      subscribe(callbacks) {
        traffic = callbacks;
        return { update() {}, retry() {}, dispose() {} };
      },
    });
    owners.push(owner);
    traffic.receive([roster(relay, "one", [viewer.pubkey], 10)]);
    gate = deferredRead();
    const opener = attachments[3];
    const last = attachments[5];
    assert.exists(opener);
    assert.exists(last);
    render(
      <MediaReviewViewer
        attachment={opener}
        initialAttachments={attachments}
        session={owner.session}
        scope="failed-gallery"
        channelId="one"
        channelName="One"
        messageId={root.id}
        initialTime={0}
        onOpenLink={() => false}
        close={() => {}}
      />,
    );
    const nextLabel = firstKind === "video" ? "Next media" : "Next image";
    const selectedMedia = () =>
      firstKind === "video"
        ? screen.getByRole("dialog").querySelector("video")
        : screen.getByRole("img", { name: "Attachment preview" });
    // The opener's known attachments remain usable while the exact read is still pending.
    expect(
      await screen.findByRole("button", { name: nextLabel }),
    ).toBeEnabled();
    await waitFor(() => expect(query).toHaveBeenCalled());
    await act(async () => gate?.reject(new Error("thread offline")));
    await screen.findByText("thread offline");
    fireEvent.click(screen.getByRole("button", { name: nextLabel }));
    fireEvent.click(screen.getByRole("button", { name: nextLabel }));
    expect(selectedMedia()).toHaveAttribute("src", last.url);
    gate = deferredRead();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(selectedMedia()).toHaveAttribute("src", last.url);
    const edit = (items: typeof attachments, time: number) =>
      signed(viewer, {
        kind: 40003,
        content: root.content,
        created_at: time,
        tags: [
          ["h", "one"],
          ["e", root.id],
          ...items.map((item) => [
            "imeta",
            `url ${item.url}`,
            `m ${mime(item.kind)}`,
          ]),
        ],
      });
    const removed = edit(
      attachments.filter((item) => item.url !== opener.url),
      2,
    );
    const retryGate = gate;
    events =
      outcome === "ready"
        ? [root]
        : outcome === "removed"
          ? [root, removed]
          : [];
    gate = undefined;
    await act(async () => retryGate.resolve(events));
    if (outcome !== "ready") {
      await screen.findAllByText(
        outcome === "removed"
          ? "Attachment unavailable."
          : "Original message unavailable.",
      );
      expect(
        screen.queryByRole("img", { name: "Attachment preview" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: nextLabel })).toBeNull();
      gate = deferredRead();
      const readsBeforeRetry = query.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(query.mock.calls.length).toBeGreaterThan(readsBeforeRetry),
      );
      expect(
        screen.queryByRole("img", { name: "Attachment preview" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: nextLabel })).toBeNull();
      const readmission = gate;
      events =
        outcome === "removed" ? [root, removed, edit(attachments, 3)] : [root];
      gate = undefined;
      await act(async () => readmission.resolve(events));
      await screen.findByRole("button", { name: nextLabel });
      return;
    }
    await waitFor(() =>
      expect(screen.queryByText("thread offline")).not.toBeInTheDocument(),
    );
    expect(selectedMedia()).toHaveAttribute("src", last.url);
    await act(async () => traffic.receive([roster(relay, "one", [], 11)]));
    await waitFor(() =>
      expect(
        screen.queryByRole("img", { name: "Attachment preview" }),
      ).toBeNull(),
    );
    expect(screen.getByRole("dialog").querySelector("video")).toBeNull();
    expect(screen.queryByRole("button", { name: nextLabel })).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "Reply to thread" }),
    ).toBeNull();
  },
);

it("keeps the image gallery reachable when the opened thumbnail is unavailable", async () => {
  await setupReview({
    kind: "image",
    openComments: false,
    media: (url) => (url.endsWith("image.png") ? undefined : url),
    extraRootTags: [
      ["imeta", "url https://fixture.test/next.png", "m image/png"],
    ],
  });
  const next = await screen.findByRole("button", { name: "Next image" });
  fireEvent.click(next);
  expect(
    screen.getByRole("img", { name: "Attachment preview" }),
  ).toHaveAttribute("src", "https://fixture.test/next.png");
});

it("navigates every mixed attachment even after a video fails", async () => {
  await setupReview({
    kind: "video",
    openComments: false,
    extraRootTags: [
      ["imeta", "url https://fixture.test/one.png", "m image/png"],
      ["imeta", "url https://fixture.test/two.png", "m image/png"],
      ["imeta", "url https://fixture.test/three.png", "m image/png"],
      ["imeta", "url https://fixture.test/last.mp4", "m video/mp4"],
    ],
  });
  await screen.findByText("1 / 5");
  const firstVideo = screen.getByRole("dialog").querySelector("video");
  assert.exists(firstVideo);
  fireEvent.error(firstVideo);
  for (let index = 2; index <= 5; index++) {
    fireEvent.click(screen.getByRole("button", { name: "Next media" }));
    await screen.findByText(`${index} / 5`);
    if (index < 5)
      expect(
        screen.getByRole("img", { name: "Attachment preview" }),
      ).toHaveAttribute(
        "src",
        `https://fixture.test/${["one", "two", "three"][index - 2]}.png`,
      );
  }
  expect(screen.getByRole("dialog").querySelector("video")).toHaveAttribute(
    "src",
    "https://fixture.test/last.mp4",
  );
  expect(screen.getByRole("button", { name: "Next media" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Previous media" }));
  await screen.findByText("4 / 5");
});

it("switches videos from a timed comment with three seconds of context and reacts on that clip", async () => {
  const firstUrl = "https://fixture.test/video.mp4";
  const secondUrl = "https://fixture.test/second.mp4";
  const { root, sign, user } = await setupReview({
    kind: "video",
    extraRootTags: [["imeta", `url ${secondUrl}`, "m video/mp4"]],
    replies: (viewer, root) => [
      message(viewer, "one", "⏱ 0:11 — first cut", 2, [
        ["e", root.id, "", "reply"],
        ["buzz:media", firstUrl],
      ]),
      message(viewer, "one", "⏱ 0:21 — 😍", 3, [
        ["e", root.id, "", "reply"],
        ["buzz:media", secondUrl],
      ]),
    ],
  });
  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const firstVideo = dialog.querySelector("video");
  assert.exists(firstVideo);
  Object.defineProperty(firstVideo, "duration", {
    configurable: true,
    value: 60,
  });
  fireEvent.durationChange(firstVideo);
  expect(
    await within(dialog).findByRole("button", { name: /^Seek to 0:11,/ }),
  ).toBeVisible();
  expect(
    within(dialog).queryByRole("button", { name: /^Seek to 0:21,/ }),
  ).toBeNull();
  expect(within(dialog).getByRole("button", { name: "0:11" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "0:21" })).toBeVisible();

  await user.click(within(dialog).getByRole("button", { name: "0:21" }));
  const secondVideo = dialog.querySelector("video");
  assert.exists(secondVideo);
  fireEvent.loadedMetadata(secondVideo);
  expect(secondVideo.currentTime).toBe(18);
  Object.defineProperty(secondVideo, "duration", {
    configurable: true,
    value: 60,
  });
  fireEvent.durationChange(secondVideo);

  expect(
    within(dialog).queryByRole("button", { name: /^Seek to 0:11,/ }),
  ).toBeNull();
  expect(
    within(dialog).getByRole("button", { name: /^Seek to 0:21,/ }),
  ).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "0:11" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "0:21" })).toBeVisible();
  secondVideo.currentTime = 21;
  await user.click(
    screen.getByRole("button", { name: "React 😍 at current frame" }),
  );
  const event = await signedTemplate(sign);
  expect(event.content).toBe("⏱ 0:21 — 😍");
  expect(event.tags).toEqual(
    expect.arrayContaining([
      ["e", root.id, "", "reply"],
      ["buzz:media", secondUrl],
    ]),
  );
});

async function signedTemplate(sign: ReturnType<typeof vi.fn>) {
  await waitFor(() => expect(sign).toHaveBeenCalled());
  return sign.mock.calls.at(-1)?.[0] as EventTemplate;
}

async function typeAndSend(
  user: ReturnType<typeof userEvent.setup>,
  text: string,
) {
  await user.type(
    await screen.findByRole("textbox", { name: "Reply to thread" }),
    text,
  );
  await user.click(screen.getByRole("button", { name: "Send message" }));
}

it.each([false, true])(
  "keeps the addressed draft when opening media (parent deleted: %s)",
  async (deleted) => {
    const peer = keypair();
    const { user, publish, root, receive } = await setupReview({
      kind: "video",
      fromThread: true,
      replies: (_viewer, root) => [
        message(peer, "one", "Specific question", 2, [
          ["e", root.id, "", "reply"],
        ]),
      ],
    });
    const row = (
      await screen.findByText("Specific question")
    ).closest<HTMLElement>("[data-message-id]");
    assert.exists(row);
    const parentId = row.dataset.messageId;
    assert.exists(parentId);
    await user.hover(row);
    await user.click(within(row).getByRole("button", { name: "Reply" }));
    await user.type(
      screen.getByRole("textbox", { name: "Reply to thread" }),
      "Keep this answer",
    );
    await user.click(
      screen.getByRole("button", { name: "Open video fullscreen" }),
    );
    const viewer = within(
      await screen.findByRole("dialog", { name: "Video review" }),
    );
    const draft = await viewer.findByRole("textbox", {
      name: "Reply to thread",
    });
    expect(draft).toHaveTextContent("Keep this answer");
    if (deleted) {
      await act(() =>
        receive(
          signed(peer, {
            kind: 5,
            content: "",
            tags: [
              ["e", parentId],
              ["h", "one"],
            ],
          }),
        ),
      );
      expect(
        await viewer.findByText("Reply target is no longer available."),
      ).toBeVisible();
      expect(
        viewer.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      await user.click(draft);
      await user.keyboard("{Enter}");
      expect(publish).not.toHaveBeenCalled();
      return;
    }
    await user.click(viewer.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(publish).toHaveBeenCalled());
    const sent = publish.mock.calls.find(([event]) => event.kind === 9)?.[0];
    assert.exists(sent);
    expect(sent.content).toContain("Keep this answer");
    expect(sent.tags).toContainEqual(["e", root.id, "", "root"]);
    expect(sent.tags).toContainEqual(["e", parentId, "", "reply"]);
  },
);

describe.each([false, true])(
  "media posted in a reply (dedicated branch: %s)",
  (inBranch) => {
    it.each(["timed", "plain", "image", "emoji"])(
      "sends a %s reply to the open conversation",
      async (mode) => {
        const { root, branch, publish, user, attachment } = await setupReview({
          kind: mode === "image" ? "image" : "video",
          attachmentInReply: true,
          inBranch,
          fromThread: true,
        });
        await user.click(
          await screen.findByRole(mode === "image" ? "link" : "button", {
            name:
              mode === "image"
                ? "Open image attachment"
                : "Open video fullscreen",
          }),
        );
        const dialog = await screen.findByRole("dialog", {
          name: mode === "image" ? "Image viewer" : "Video review",
        });
        if (mode === "image") {
          await within(dialog).findByRole("textbox", {
            name: "Reply to thread",
          });
          expect(
            screen.queryByLabelText("Comment at current frame"),
          ).toBeNull();
        } else {
          const check = await screen.findByRole("checkbox", {
            name: "Comment at current frame",
          });
          expect(check).toBeChecked();
          if (mode === "plain") await user.click(check);
        }
        if (mode === "emoji") {
          const video = document.querySelector("video");
          assert.exists(video);
          video.currentTime = 72;
          await user.click(
            screen.getByRole("button", { name: "React 👍 at current frame" }),
          );
        } else await typeAndSend(user, "adjust the cut");
        await waitFor(() => expect(publish).toHaveBeenCalled());
        const event = publish.mock.calls.find(([row]) => row.kind === 9)?.[0];
        assert.exists(event);
        expect(event.tags).toContainEqual(["h", "one"]);
        const timed = mode === "timed" || mode === "emoji";
        expect(event.kind).toBe(9);
        expect(event.content).toBe(
          (timed ? (mode === "emoji" ? "⏱ 1:12 — " : "⏱ 0:00 — ") : "") +
            (mode === "emoji" ? "👍" : "adjust the cut"),
        );
        expect(event.tags.filter(([tag]) => tag === "e")).toEqual(
          branch
            ? [
                ["e", root.id, "", "root"],
                ["e", branch.id, "", "reply"],
              ]
            : [["e", root.id, "", "reply"]],
        );
        expect(event.tags.filter(([tag]) => tag === "buzz:media")).toEqual(
          timed ? [["buzz:media", attachment.url]] : [],
        );
      },
    );
  },
);

it.each(["pointer", "keyboard"] as const)(
  "pauses video only when %s focus enters the comment composer",
  async (input) => {
    const { user } = await setupReview({ kind: "video" });
    const checkbox = await screen.findByRole("checkbox", {
      name: "Comment at current frame",
    });
    const video = document.querySelector("video");
    assert.exists(video);
    const pause = vi.spyOn(video, "pause");
    if (input === "keyboard") {
      // jsdom has no layout; expose tab stops to the viewer's focus trap.
      vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
        new DOMRect(0, 0, 100, 20),
      ] as unknown as DOMRectList);
    }

    await user.click(checkbox);

    expect(checkbox).toHaveFocus();
    expect(checkbox).not.toBeChecked();
    expect(pause).not.toHaveBeenCalled();

    const composer = screen.getByRole("textbox", { name: "Reply to thread" });
    if (input === "keyboard") await user.tab();
    else await user.click(composer);

    expect(composer).toHaveFocus();
    expect(pause).toHaveBeenCalledOnce();

    // The user can enter a comment before a slow clip has metadata.
    const play = vi.spyOn(video, "play").mockClear();
    fireEvent.loadedMetadata(video);
    expect(play).not.toHaveBeenCalled();
  },
);

it("seeks the review video from a timecode reply when the thread has one video", async () => {
  const { user } = await setupReview({
    kind: "video",
    replies: (viewer, root) => [
      message(viewer, "one", "⏱ 0:42 — jump here", 2, [
        ["e", root.id, "", "reply"],
      ]),
    ],
  });
  await screen.findByText("jump here");
  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const video = dialog.querySelector("video");
  assert.exists(video);
  const play = vi.fn(async () => {});
  const pause = vi.spyOn(video, "pause");
  // jsdom does not implement media playback, so play() needs a test stub.
  Object.defineProperty(video, "play", { configurable: true, value: play });

  await user.click(screen.getByRole("button", { name: "0:42" }));

  // jsdom media time remains at initialTime until the seek handler sets it.
  expect(video.currentTime).toBe(42);
  expect(play).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
});

it("plays a fresh inline timecode when a thread reopens at its first request number", async () => {
  const { user, root, attachment, reopenThread } = await setupReview({
    kind: "video",
    fromThread: "inline",
    media: (url) => `/api/relay/media?url=${encodeURIComponent(url)}`,
    replies: (viewer, root) => [
      message(viewer, "one", "[00:05] Seek the video", 2, [
        ["e", root.id, "", "reply"],
      ]),
    ],
  });
  const seek = async (count: number) => {
    await user.click(await screen.findByRole("button", { name: "00:05" }));
    const video = document.querySelector("video");
    assert.exists(video);
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(5);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(count);
  };
  await seek(1);
  // The same group can also be hidden and shown in a second view.
  const group = mediaGroupKey(root.id, attachment.url);
  act(() => setMediaCollapsed("review-video", group, true));
  act(() => setMediaCollapsed("review-video", group, false));
  const video = document.querySelector("video");
  assert.exists(video);
  fireEvent.loadedMetadata(video);
  expect(video.currentTime).toBe(0);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Hide video" }));
  reopenThread();
  expect(await screen.findByRole("button", { name: "Video" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await seek(2);
});

it.each([
  ["00:01", 2, 0],
  ["00:03", 10, 0],
  ["00:42.5", 60, 39.5],
])(
  "opens a thread timestamp %s with three seconds of context (duration %s)",
  async (timestamp, duration, expectedTime) => {
    const { user, attachmentOwner, openReview } = await setupReview({
      kind: "video",
      fromThread: true,
      attachmentInReply: true,
      replies: (viewer, root) => [
        message(viewer, "one", `[${timestamp}] Seek the reply video`, 3, [
          ["e", root.id, "", "reply"],
        ]),
      ],
    });
    expect(await screen.findByText("Seek the reply video")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: timestamp }));
    expect(openReview).toHaveBeenCalledExactlyOnceWith(
      attachmentOwner.id,
      expect.objectContaining({ kind: "video" }),
      expectedTime,
      true,
    );
    const dialog = await screen.findByRole("dialog", { name: "Video review" });
    const video = dialog.querySelector("video");
    assert.exists(video);
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: duration,
    });
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(expectedTime);
  },
);

it("keeps thread timestamps noninteractive when a reply video conflicts with a root video", async () => {
  const { openReview } = await setupReview({
    kind: "video",
    fromThread: true,
    attachmentInReply: true,
    extraRootTags: [
      ["imeta", "url https://fixture.test/other.mp4", "m video/mp4"],
    ],
    replies: (viewer, root) => [
      message(viewer, "one", "[00:42.5] Ambiguous target", 3, [
        ["e", root.id, "", "reply"],
      ]),
    ],
  });
  expect(await screen.findByText("Ambiguous target")).toBeVisible();
  expect(screen.getByText("00:42.5").tagName).toBe("SPAN");
  expect(screen.queryByRole("button", { name: "00:42.5" })).toBeNull();
  expect(openReview).not.toHaveBeenCalled();
});

it("opens the tagged reply video even when the root has another video", async () => {
  const { user, openReview, attachmentOwner, attachment } = await setupReview({
    kind: "video",
    fromThread: true,
    attachmentInReply: true,
    extraRootTags: [
      ["imeta", "url https://fixture.test/other.mp4", "m video/mp4"],
    ],
    replies: (viewer, root) => [
      message(viewer, "one", "⏱ 0:12 — Second clip", 4, [
        ["e", root.id, "", "reply"],
        ["buzz:media", "https://fixture.test/video.mp4"],
      ]),
    ],
  });
  await user.click(await screen.findByRole("button", { name: "0:12" }));
  expect(openReview).toHaveBeenCalledExactlyOnceWith(
    attachmentOwner.id,
    expect.objectContaining(attachment),
    9,
    true,
  );
});

it.each(["https://fixture.test/gone.mp4", "invalid"])(
  "does not redirect %s to the only remaining video",
  async (url) => {
    await setupReview({
      kind: "video",
      fromThread: true,
      replies: (viewer, root) => [
        message(viewer, "one", "⏱ 0:12 — Removed clip", 3, [
          ["e", root.id, "", "reply"],
          ["buzz:media", url],
        ]),
      ],
    });
    expect(await screen.findByText("Removed clip")).toBeVisible();
    expect(screen.queryByRole("button", { name: "0:12" })).toBeNull();
  },
);

it("keeps root-parented legacy timecodes visible across a reply-video gallery", async () => {
  const { user } = await setupReview({
    kind: "video",
    attachmentInReply: true,
    extraRootTags: [
      ["imeta", "url https://fixture.test/other.mp4", "m video/mp4"],
    ],
    replies: (viewer, root) => [
      message(viewer, "one", "⏱ 0:42 — legacy comment", 3, [
        ["e", root.id, "", "reply"],
      ]),
    ],
  });
  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const firstVideo = dialog.querySelector("video");
  assert.exists(firstVideo);
  Object.defineProperty(firstVideo, "duration", {
    configurable: true,
    value: 60,
  });
  fireEvent.durationChange(firstVideo);
  expect(
    await within(dialog).findByRole("button", { name: "0:42" }),
  ).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Next media" }));
  const secondVideo = dialog.querySelector("video");
  assert.exists(secondVideo);
  Object.defineProperty(secondVideo, "duration", {
    configurable: true,
    value: 60,
  });
  fireEvent.durationChange(secondVideo);
  expect(
    await within(dialog).findByRole("button", { name: "0:42" }),
  ).toBeVisible();
});

it.each([false, true])(
  "seeks the selected full-viewer video with multiple videos (thread entry: %s)",
  async (fromThread) => {
    const { user } = await setupReview({
      kind: "video",
      fromThread,
      extraRootTags: [
        ["imeta", "url https://fixture.test/other.mp4", "m video/mp4"],
      ],
      replies: (viewer, root) => [
        message(viewer, "one", "⏱ 0:42 — keep text", 2, [
          ["e", root.id, "", "reply"],
        ]),
      ],
    });
    expect(await screen.findByText("keep text")).toBeVisible();
    if (fromThread) {
      expect(screen.getByText("0:42").tagName).toBe("SPAN");
      expect(screen.queryByRole("button", { name: "0:42" })).toBeNull();
      const expand = screen.getAllByRole("button", {
        name: "Open video fullscreen",
      })[0];
      assert.exists(expand);
      await user.click(expand);
    }
    const dialog = await screen.findByRole("dialog", { name: "Video review" });
    const video = dialog.querySelector("video");
    assert.exists(video);
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 100,
    });
    fireEvent.durationChange(video);
    await user.click(
      await within(dialog).findByRole("button", { name: "0:42" }),
    );
    expect(video.currentTime).toBe(42);
    video.currentTime = 1;
    await user.click(
      within(dialog).getByRole("button", { name: /^Seek to 0:42,/ }),
    );
    expect(video.currentTime).toBe(42);
  },
);

it.each(["[00:42.5]", "[00:42.5]No space", "[00:42.5]\nNew line"])(
  "seeks timestamp-only and compact legacy comments: %s",
  async (content) => {
    const { user } = await setupReview({
      kind: "video",
      replies: (viewer, root) => [
        message(viewer, "one", content, 3, [["e", root.id, "", "reply"]]),
      ],
    });
    const chip = await screen.findByRole("button", { name: "00:42.5" });
    await user.click(chip);
    expect(document.querySelector("video")?.currentTime).toBe(42.5);
  },
);

it.each([
  { fromThread: false, attachmentInReply: false },
  { fromThread: true, attachmentInReply: false },
  { fromThread: false, attachmentInReply: true },
  { fromThread: true, attachmentInReply: true },
])(
  "resolves the same comments and reply root from $fromThread thread entry, reply attachment $attachmentInReply",
  async (entry) => {
    const { user, root, sign, attachmentOwner, openReview } = await setupReview(
      {
        kind: "video",
        ...entry,
        replies: (viewer, root) => [
          message(viewer, "one", "[00:42.5] Shared comment", 3, [
            ["e", root.id, "", "reply"],
          ]),
        ],
      },
    );
    if (entry.fromThread) {
      await user.click(
        await screen.findByRole("button", { name: "Open video fullscreen" }),
      );
      expect(openReview).toHaveBeenCalledWith(
        attachmentOwner.id,
        expect.objectContaining({ kind: "video" }),
        0,
        true,
      );
    }
    const dialog = await screen.findByRole("dialog", { name: "Video review" });
    expect(await screen.findByText("Shared comment")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "00:42.5" }));
    expect(dialog.querySelector("video")?.currentTime).toBe(42.5);
    await typeAndSend(user, "Same conversation");
    const event = await signedTemplate(sign);
    expect(event.content).toBe("⏱ 0:42 — Same conversation");
    expect(event.tags).toContainEqual(["e", root.id, "", "reply"]);
  },
);

it("shares legacy fractional timecodes between timeline markers and sidebar and stamps quick reactions", async () => {
  const { user, sign, root } = await setupReview({
    kind: "video",
    replies: (viewer, root) => [
      message(viewer, "one", "[00:42.5] A fractional timestamp comment", 2, [
        ["e", root.id, "", "reply"],
      ]),
    ],
  });
  await screen.findByText("A fractional timestamp comment");
  const video = document.querySelector("video");
  assert.exists(video);
  vi.spyOn(video, "pause").mockImplementation(() => {});
  Object.defineProperty(video, "duration", { configurable: true, value: 100 });
  fireEvent.durationChange(video);
  await user.click(screen.getByRole("button", { name: /^Seek to 00:42.5/ }));
  expect(video.currentTime).toBe(42.5);
  video.currentTime = 1;
  await user.click(screen.getByRole("button", { name: "00:42.5" }));
  expect(video.currentTime).toBe(42.5);
  await user.click(
    screen.getByRole("button", { name: "React 👍 at current frame" }),
  );
  const event = await signedTemplate(sign);
  expect(event.content).toBe("⏱ 0:42 — 👍");
  expect(event.tags).toContainEqual(["e", root.id, "", "reply"]);
  expect(
    await screen.findByRole("button", { name: /^Seek to 0:42,/ }),
  ).toBeInTheDocument();
});

it("plays only one attachment at a time across the stage and thread", async () => {
  const { user } = await setupReview({
    kind: "video",
    media: (url) => `/api/relay/media?url=${encodeURIComponent(url)}`,
    extraRootTags: [
      [
        "imeta",
        "url https://fixture.test/note.mp3",
        "m audio/mpeg",
        "filename note.mp3",
      ],
    ],
  });
  const drawer = await screen.findByRole("complementary", { name: "Thread" });
  const stage = document.querySelector("[data-review-stage]");
  assert(stage instanceof HTMLElement);
  // jsdom has no media engine. Model native playback separately for each element.
  const playing = new Set<HTMLMediaElement>();
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(
    function (this: HTMLMediaElement) {
      return !playing.has(this);
    },
  );
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (
    this: HTMLMediaElement,
  ) {
    playing.add(this);
    fireEvent.play(this);
  });
  vi.mocked(HTMLMediaElement.prototype.pause).mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (playing.delete(this)) fireEvent.pause(this);
  });
  const start = async (region: HTMLElement, name = "video") => {
    await user.click(
      await within(region).findByRole("button", { name: `Play ${name}` }),
    );
    expect(
      screen.getAllByRole("button", { name: /^Pause (video|note\.mp3)$/ }),
    ).toHaveLength(1);
    expect(
      within(region).getByRole("button", { name: `Pause ${name}` }),
    ).toBeVisible();
  };
  await start(stage);
  await start(drawer);
  await start(stage);
  await start(drawer, "note.mp3");
  await start(stage);
});

/** A thread whose reply box starts tagged: the viewer's latest reply notified
 * an agent, or the workspace's default names it. */
async function setupTaggedThread(by: "history" | "workspace" = "history") {
  const agent = keypair();
  const fixture = await setupReview({
    kind: "image",
    fromThread: true,
    beneath: true,
    typingAgent: agent,
    workspaceAgent: by === "workspace",
    replies:
      by === "history"
        ? (viewer, root) => [
            message(viewer, "one", "Please look", 2, [
              ["e", root.id, "", "reply"],
              ["p", agent.pubkey],
            ]),
          ]
        : () => [],
  });
  await act(() => fixture.owner.session.agentLibrary.refresh());
  // Nothing in the thread names the workspace's agent, so load it as the app has.
  await act(() =>
    fixture.owner.session.profiles.ensure([agent.pubkey], "foreground"),
  );
  const threadBox = await screen.findByRole("textbox", {
    name: "Reply to thread",
  });
  await waitFor(() => expect(threadBox).toHaveTextContent("@Comment agent"));
  const openViewer = async () => {
    await fixture.user.click(
      screen.getByRole("link", { name: "Open image attachment" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Image viewer" });
    // A thread with no replies opens with its comments closed.
    const show = screen.queryByRole("button", { name: "Show thread" });
    if (show) await fixture.user.click(show);
    return within(dialog).findByRole("textbox", { name: "Reply to thread" });
  };
  return { ...fixture, agent, openViewer };
}

it.each(["history", "workspace"] as const)(
  "tags the same agent from the viewer as from the thread's reply box (%s)",
  async (by) => {
    const { user, publish, agent, openViewer } = await setupTaggedThread(by);
    const box = await openViewer();
    await waitFor(() => expect(box).toHaveTextContent("@Comment agent"));
    await user.type(box, "adjust the cut");
    // The two boxes share one draft, tag included.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const threadBox = screen.getByRole("textbox", { name: "Reply to thread" });
    expect(threadBox).toHaveTextContent("@Comment agent");
    expect(threadBox).toHaveTextContent("adjust the cut");
    await openViewer();
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(publish).toHaveBeenCalled());
    const event = publish.mock.calls.find(([row]) => row.kind === 9)?.[0];
    expect(event?.content).toContain("adjust the cut");
    expect(event?.tags).toContainEqual(["p", agent.pubkey]);
  },
);

it.each(["tagged", "removed", "removed from an empty draft"] as const)(
  "answers the draft's chosen reply as the thread box would (%s)",
  async (tag) => {
    const agent = keypair();
    let replyId = "";
    const { user, owner, root, publish } = await setupReview({
      kind: "image",
      fromThread: true,
      beneath: true,
      typingAgent: agent,
      replies: (_viewer, root) => {
        const reply = message(agent, "one", "Done", 2, [
          ["e", root.id, "", "reply"],
        ]);
        replyId = reply.id;
        return [reply];
      },
    });
    await screen.findByText("Done");
    await act(() => owner.session.agentLibrary.refresh());
    act(() =>
      setReplyTarget(
        owner.session,
        "review-image",
        threadDraftKey("one", root.id),
        replyId,
      ),
    );
    const threadBox = screen.getByRole("textbox", { name: "Reply to thread" });
    await waitFor(() => expect(threadBox).toHaveTextContent("@Comment agent"));
    const empty = tag === "removed from an empty draft";
    if (!empty) await user.type(threadBox, "once more");
    if (tag !== "tagged")
      await user.click(
        screen.getAllByRole("button", {
          name: /^Remove (mention|agent) Comment agent/,
        })[0] as HTMLElement,
      );
    const open = () =>
      user.click(screen.getByRole("link", { name: "Open image attachment" }));
    await open();
    if (empty) {
      // A second showing of the viewer must not forget the refusal.
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await open();
    }
    const dialog = await screen.findByRole("dialog", { name: "Image viewer" });
    const box = await within(dialog).findByRole("textbox", {
      name: "Reply to thread",
    });
    await user.type(box, " please");
    expect(box.textContent?.includes("@Comment agent")).toBe(tag === "tagged");
    const cancel = () =>
      within(dialog).queryByRole("button", { name: "Cancel reply target" });
    expect(cancel()).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(publish).toHaveBeenCalled());
    const event = publish.mock.calls.find(([row]) => row.kind === 9)?.[0];
    expect(event?.tags.some((t) => t[0] === "p" && t[1] === agent.pubkey)).toBe(
      tag === "tagged",
    );
    expect(event?.tags).toContainEqual(["e", replyId, "", "reply"]);
    await waitFor(() => expect(cancel()).toBeNull());
  },
);

it.each([
  ["viewer", "history"],
  ["thread", "history"],
  ["thread", "workspace"],
] as const)(
  "keeps a tag removed in the %s box out of both (%s)",
  async (where, by) => {
    const { user, openViewer } = await setupTaggedThread(by);
    const remove = () =>
      user.click(
        screen.getAllByRole("button", {
          name: /^Remove (mention|agent) Comment agent/,
        })[0] as HTMLElement,
      );
    if (where === "thread") await remove();
    let box = await openViewer();
    if (where === "viewer") {
      await waitFor(() => expect(box).toHaveTextContent("@Comment agent"));
      await remove();
    }
    await waitFor(() => expect(box).not.toHaveTextContent("@Comment agent"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("textbox", { name: "Reply to thread" }),
    ).not.toHaveTextContent("@Comment agent");
    box = await openViewer();
    expect(box).not.toHaveTextContent("@Comment agent");
  },
);

it.each([
  [[["t", "dm"]]],
  [[["t", "stream"], ["private"], ["t", "buzz.solo"]]],
])(
  "adds no workspace default to a picture comment in a DM or Solo chat (%j)",
  async (channelTags) => {
    const agent = keypair();
    const { user, owner } = await setupReview({
      kind: "image",
      fromThread: true,
      beneath: true,
      typingAgent: agent,
      workspaceAgent: true,
      channelTags,
    });
    await act(() => owner.session.agentLibrary.refresh());
    await act(() =>
      owner.session.profiles.ensure([agent.pubkey], "foreground"),
    );
    await user.click(
      await screen.findByRole("link", { name: "Open image attachment" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Image viewer" });
    if (channelTags.some((tag) => tag.includes("buzz.solo"))) {
      expect(
        within(dialog).queryByRole("complementary", { hidden: true }),
      ).toBeNull();
      return;
    }
    const show = screen.queryByRole("button", { name: "Show thread" });
    if (show) await user.click(show);
    const box = await within(dialog).findByRole("textbox", {
      name: "Reply to thread",
    });
    expect(box).not.toHaveTextContent("@Comment agent");
  },
);

it("a held video review sends no quick reaction and keeps its comment in its own draft", async () => {
  const { user, sign } = await setupReview({ kind: "video", held: true });
  expect(
    await screen.findByRole("button", { name: "React 👍 at current frame" }),
  ).toBeDisabled();
  await user.type(
    await screen.findByRole("textbox", { name: "Reply to thread" }),
    "Comment words",
  );
  const saved = () =>
    Object.keys(localStorage).filter((key) => key.startsWith("buzz-view.v1:"));
  await waitFor(() =>
    expect(saved().some((key) => key.includes('"draft:one:thread:'))).toBe(
      true,
    ),
  );
  expect(saved().some((key) => key.includes("reply-hold:"))).toBe(false);
  expect(sign).not.toHaveBeenCalled();
});

it.each(["image", "video"] as const)(
  "starts an empty %s review with comments closed and keeps their draft",
  async (kind) => {
    const { user } = await setupReview({ kind, openComments: false });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(
        dialog.querySelector('[aria-label="Reply to thread"]'),
      ).not.toBeNull(),
    );
    expect(dialog).toHaveAttribute("data-comments-hidden");
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show thread" }));
    const composer = await screen.findByRole("textbox", {
      name: "Reply to thread",
    });
    await user.type(composer, "Keep this draft");
    await user.click(screen.getByRole("button", { name: "Hide thread" }));
    await user.click(screen.getByRole("button", { name: "Show thread" }));
    expect(screen.getByRole("textbox", { name: "Reply to thread" })).toBe(
      composer,
    );
    expect(composer).toHaveTextContent("Keep this draft");
  },
);

it.each(["click", "menu"])(
  "hands a thread link to the host by %s and closes the viewer on success",
  async (route) => {
    const openLink = vi.fn(() => true);
    const openThreadTab = vi.fn(() => true);
    const target = `buzz://message?channel=one&id=${"a".repeat(64)}`;
    await setupReview({
      kind: "image",
      openComments: false,
      openLink,
      openThreadTab,
      replies: (viewer, root) => [
        message(viewer, "one", `See <${target}>`, 2, [
          ["e", root.id, "", "reply"],
        ]),
      ],
    });
    const comments = await screen.findByRole("complementary", {
      name: "Thread",
    });
    const link = (await within(comments).findAllByRole("link")).find(
      (item) => item.getAttribute("href") === target,
    );
    assert.exists(link);
    if (route === "menu") {
      fireEvent.contextMenu(link);
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Open link" }),
      );
      expect(openThreadTab).toHaveBeenCalledWith(
        "one",
        "a".repeat(64),
        "a".repeat(64),
      );
      expect(openLink).not.toHaveBeenCalled();
    } else {
      await userEvent.click(link);
      expect(openLink).toHaveBeenCalled();
    }
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

it("shows only media while moving between files in a Solo chat", async () => {
  const { user } = await setupReview({
    kind: "video",
    solo: true,
    openComments: false,
    extraRootTags: [
      ["imeta", "url https://fixture.test/next.png", "m image/png"],
    ],
    replies: (viewer, root) => [
      message(viewer, "one", "Older reply", 2, [["e", root.id, "", "reply"]]),
    ],
  });
  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const next = await within(dialog).findByRole("button", {
    name: "Next media",
  });
  expect(dialog.querySelector("video")).toBeInTheDocument();
  expect(
    within(dialog).queryByRole("button", { name: /React .* at current frame/ }),
  ).toBeNull();
  function expectMediaOnly() {
    expect(
      within(dialog).queryByRole("complementary", { hidden: true }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /^(Show|Hide) thread$/ }),
    ).toBeNull();
    expect(within(dialog).queryByRole("separator")).toBeNull();
  }
  expectMediaOnly();
  await user.click(next);
  expectMediaOnly();
  expect(screen.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
});

it("shows the original message and remembers the last agent on open and after send", async () => {
  const agent = keypair();
  const { owner, user, publish } = await setupReview({
    kind: "image",
    openComments: false,
    typingAgent: agent,
    replies: (viewer, root) => [
      message(viewer, "one", "Earlier request", 2, [
        ["e", root.id, "", "reply"],
        ["p", agent.pubkey],
      ]),
    ],
  });
  await owner.session.profiles.ensure([agent.pubkey], "background");
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(await within(thread).findByText("image root")).toBeVisible();
  const tag = { name: `Remove mention Comment agent ${agent.pubkey}` };
  expect(await within(thread).findByRole("button", tag)).toBeVisible();
  await typeAndSend(user, "Next request");
  await waitFor(() =>
    expect(
      publish.mock.calls.some(
        ([event]) =>
          event.kind === 9 &&
          event.tags.some(([key, id]) => key === "p" && id === agent.pubkey),
      ),
    ).toBe(true),
  );
  expect(await within(thread).findByText(/Next request/)).toBeVisible();
  expect(await within(thread).findByRole("button", tag)).toBeVisible();
});

it("opens the thread with the image but reads only after a visible reply dwells in focus", async () => {
  const peer = keypair();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { readThrough } = await setupReview({
    kind: "image",
    trackReads: true,
    openComments: false,
    replies: (_viewer, root) => [
      message(peer, "one", "Photo feedback", 2, [["e", root.id, "", "reply"]]),
    ],
  });
  const reply = (
    await screen.findByText("Photo feedback")
  ).closest<HTMLElement>("[data-message-id]");
  assert.exists(reply);
  const history = screen.getByLabelText("Thread messages");
  // jsdom has no layout. Move the last reply into the viewport just before hiding.
  const visible = new DOMRect(0, 0, 500, 500);
  vi.spyOn(history, "getClientRects").mockReturnValue([
    visible,
  ] as unknown as DOMRectList);
  vi.spyOn(history, "getBoundingClientRect").mockReturnValue(visible);
  const bounds = vi
    .spyOn(reply, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 600, 500, 40));
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  const dwell = () => act(() => vi.advanceTimersByTimeAsync(500));
  try {
    await dwell();
    expect(readThrough()).toBeUndefined();
    act(() => history.focus());
    await dwell();
    expect(readThrough()).toBeUndefined();
    bounds.mockReturnValue(new DOMRect(0, 20, 500, 40));
    fireEvent.scroll(history);
    fireEvent.click(screen.getByRole("button", { name: "Hide thread" }));
    await dwell();
    expect(readThrough()).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Show thread" }));
    act(() => history.focus());
    fireEvent.scroll(history);
    await dwell();
    expect(readThrough()).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["image", "video"] as const)(
  "shows incoming agent typing in %s comments before any reply arrives",
  async (kind) => {
    const typingAgent = keypair();
    const { owner, root } = await setupReview({ kind, typingAgent });
    const agent = typingAgent.pubkey;
    await owner.session.profiles.ensure([agent], "background");
    const typing = [{ pubkey: agent, channelId: "one", threadRootId: root.id }];
    vi.spyOn(owner.session.typing, "snapshot").mockReturnValue(typing);
    vi.spyOn(owner.session.typing, "channel").mockImplementation((channelId) =>
      channelTyping(
        { snapshot: () => typing, subscribe: () => () => {} },
        channelId,
      ),
    );
    // Closing and reopening the comments mounts the real host with the new signal.
    fireEvent.click(screen.getByRole("button", { name: "Hide thread" }));
    fireEvent.click(screen.getByRole("button", { name: "Show thread" }));
    const comments = await screen.findByRole("complementary", {
      name: "Thread",
    });
    expect(
      await within(comments).findByRole("button", {
        name: /Activity:.*working/,
      }),
    ).toBeVisible();
  },
);

it("uses only the stripped sender note in a timed forward marker", async () => {
  const note = "⏱ 0:21 — Review this cut";
  await setupReview({
    kind: "video",
    replies: (viewer, root) => {
      const snapshot = {
        id: "a".repeat(64),
        channelId: "source",
        authorId: "b".repeat(64),
        authorName: "Original Author",
        createdAt: 1,
        content: "Copied content",
      };
      return [
        message(viewer, "one", forwardBody(snapshot, note), 2, [
          ["e", root.id, "", "reply"],
          forwardTag(snapshot),
        ]),
      ];
    },
  });
  await screen.findByText("Review this cut");
  const video = document.querySelector("video");
  assert.exists(video);
  Object.defineProperty(video, "duration", { configurable: true, value: 60 });
  fireEvent.durationChange(video);
  const marker = await screen.findByRole("button", { name: /^Seek to 0:21,/ });
  fireEvent.focus(marker);
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip.textContent).toMatch(/^0:21 · .*: Review this cut$/);
  expect(tooltip.textContent).not.toMatch(
    /Forwarded message|Original Author|Copied content|⏱/,
  );
});

it("keeps the comment composer forward announcer inside the media-review modal", async () => {
  const { owner, source } = await setupReview({
    kind: "image",
    forwardSource: true,
  });
  const input = await screen.findByRole("textbox", { name: "Reply to thread" });
  const dialog = input.closest('[role="dialog"][aria-modal="true"]');
  expect(dialog).not.toBeNull();
  const announcement = document.getElementById(
    `${input.id}-forward-announcement`,
  );
  expect(announcement).not.toBeNull();
  expect(announcement?.parentElement).toBe(dialog);
  expect(announcement).toHaveAttribute("aria-live", "polite");
  const partition = splitPartition(owner.session.scope);
  assert.exists(partition);
  const payload = forwardClipboard(
    {
      version: 1,
      origin: partition.communityOrigin,
      channelId: "private-source",
      id: source.id,
    },
    "Private forward source",
  );
  fireEvent.paste(input, {
    clipboardData: {
      getData: (type: string) =>
        type === "text/html" ? payload.html : payload.text,
      items: [],
    },
  });
  await waitFor(() =>
    expect(announcement).toHaveTextContent(
      /Everyone in #One will be able to read/,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Hide thread" }));
  expect(announcement).toBeEmptyDOMElement();
  expect(document.getElementById(`${input.id}-forward-announcement`)).toBe(
    announcement,
  );
  fireEvent.click(screen.getByRole("button", { name: "Show thread" }));
  await waitFor(() =>
    expect(announcement).toHaveTextContent(
      /Everyone in #One will be able to read/,
    ),
  );
  expect(document.getElementById(`${input.id}-forward-announcement`)).toBe(
    announcement,
  );
});

it("nests subthread replies under their parent branch with top-level day dividers only", async () => {
  const peer = keypair();
  const day1 = 1_700_000_000;
  const day2 = day1 + 86_400;
  const { user } = await setupReview({
    kind: "image",
    replies: (viewer, root) => {
      const parentA = message(peer, "one", "Top-level A", day1, [
        ["e", root.id, "", "reply"],
      ]);
      const siblingB = message(peer, "one", "Top-level B", day1 + 60, [
        ["e", root.id, "", "reply"],
      ]);
      const childA1 = message(viewer, "one", "Nested under A", day2, [
        ["e", root.id, "", "root"],
        ["e", parentA.id, "", "reply"],
      ]);
      const grandchildA2 = message(peer, "one", "Deep reply in A", day2 + 60, [
        ["e", root.id, "", "root"],
        ["e", childA1.id, "", "reply"],
      ]);
      const viewerBranch = message(viewer, "one", "Viewer branch", day1 + 120, [
        ["e", root.id, "", "reply"],
      ]);
      const viewerChild = message(peer, "one", "Reply to viewer", day1 + 180, [
        ["e", root.id, "", "root"],
        ["e", viewerBranch.id, "", "reply"],
      ]);
      return [
        parentA,
        siblingB,
        childA1,
        grandchildA2,
        viewerBranch,
        viewerChild,
      ];
    },
  });
  const comments = await screen.findByRole("complementary", {
    name: "Thread",
  });
  expect(await within(comments).findByText("Top-level A")).toBeVisible();
  expect(within(comments).getByText("Top-level B")).toBeVisible();
  expect(within(comments).getByText("Viewer branch")).toBeVisible();
  expect(within(comments).queryByText("Nested under A")).toBeNull();
  expect(within(comments).queryByText("Deep reply in A")).toBeNull();
  expect(within(comments).queryByText("Reply to viewer")).toBeNull();

  // Only one top-level day divider exists (all top-level replies are on day1).
  const initialDividers = comments.querySelectorAll("time").length;
  await user.click(
    within(comments).getByRole("button", { name: "View 2 replies" }),
  );
  expect(within(comments).getByText("Nested under A")).toBeVisible();
  expect(within(comments).getByText("Deep reply in A")).toBeVisible();

  // Nested replies render inside Top-level A's branch, ahead of Top-level B.
  const order = [...comments.querySelectorAll("[data-message-id]")].map(
    (node) => node.textContent ?? "",
  );
  const indexA = order.findIndex((text) => text.includes("Top-level A"));
  const indexChild1 = order.findIndex((text) =>
    text.includes("Nested under A"),
  );
  const indexChild2 = order.findIndex((text) =>
    text.includes("Deep reply in A"),
  );
  const indexB = order.findIndex((text) => text.includes("Top-level B"));
  expect(indexA).toBeGreaterThanOrEqual(0);
  expect(indexChild1).toBeGreaterThan(indexA);
  expect(indexChild2).toBeGreaterThan(indexChild1);
  expect(indexB).toBeGreaterThan(indexChild2);
  // Day 2 nested replies must not introduce an out-of-order day divider inside the branch.
  const branchA = within(comments)
    .getByText("Top-level A")
    .closest('[data-depth="0"]');
  assert.exists(branchA);
  expect(
    within(branchA as HTMLElement).queryAllByRole("separator"),
  ).toHaveLength(0);
  expect(comments.querySelectorAll("time").length).toBeGreaterThan(
    initialDividers,
  );

  // Collapsing folds the branch back and restores the summary button.
  await user.click(
    within(comments).getByRole("button", { name: "Collapse 2 replies" }),
  );
  expect(within(comments).queryByText("Nested under A")).toBeNull();
  expect(
    within(comments).getByRole("button", { name: "View 2 replies" }),
  ).toHaveFocus();
});

it("auto-expands the owning branch for media posted in a nested reply while leaving other branches collapsed", async () => {
  const peer = keypair();
  const nestedUrl = "https://fixture.test/nested.mp4";
  const viewer = keypair();
  const relay = keypair();
  const root = message(viewer, "one", "Root thread", 1);
  const branchA = message(peer, "one", "Branch A parent", 2, [
    ["e", root.id, "", "reply"],
  ]);
  const mediaReply = message(peer, "one", "Video inside branch A", 3, [
    ["e", root.id, "", "root"],
    ["e", branchA.id, "", "reply"],
    ["imeta", `url ${nestedUrl}`, "m video/mp4"],
  ]);
  const siblingB = message(peer, "one", "Branch B parent", 4, [
    ["e", root.id, "", "reply"],
  ]);
  const unrelatedChild = message(viewer, "one", "Branch B nested reply", 5, [
    ["e", root.id, "", "root"],
    ["e", siblingB.id, "", "reply"],
  ]);
  const events = [root, branchA, mediaReply, siblingB, unrelatedChild];
  let traffic: LiveCallbacks | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: "https://relay.example",
      media: (url) => url,
      subscribe(callbacks) {
        traffic = callbacks;
        return { update() {}, retry() {}, dispose() {} };
      },
      async query(filters) {
        return (
          threadWindowQuery(
            { relay, scope: "https://relay.example", viewer: viewer.pubkey },
            filters,
            events,
          ) ??
          filters.flatMap((filter) => {
            if (filter.kinds?.includes(39002) || filter.kinds?.includes(39000))
              return [
                roster(relay, "one", [viewer.pubkey, peer.pubkey]),
                metadata(relay, "one", "One"),
              ];
            if (filter.ids)
              return events.filter((event) => filter.ids?.includes(event.id));
            return [];
          })
        );
      },
    },
    { outboxStorage: { load: () => [], save: () => {} } },
  );
  owners.push(owner);
  await owner.session.read([
    { kinds: [39002, 39000], "#d": ["one"], limit: 10 },
  ]);
  const user = userEvent.setup();
  render(
    <MediaReviewViewer
      attachment={{ url: nestedUrl, kind: "video" }}
      session={owner.session}
      scope="nested-media-owner"
      channelId="one"
      channelName="One"
      messageId={mediaReply.id}
      initialTime={0}
      onOpenLink={() => false}
      close={() => {}}
    />,
  );
  const comments = await screen.findByRole("complementary", {
    name: "Thread",
  });
  // Branch A auto-expands because it owns the opened video; Branch B stays collapsed.
  expect(
    await within(comments).findByText("Video inside branch A"),
  ).toBeVisible();
  expect(within(comments).getByText("Branch B parent")).toBeVisible();
  expect(within(comments).queryByText("Branch B nested reply")).toBeNull();
  expect(
    within(comments).getByRole("button", { name: "View 1 reply" }),
  ).toBeVisible();

  // Manual collapse of the auto-expanded branch holds through later tree updates.
  await user.click(
    within(comments).getByRole("button", { name: "Collapse 1 reply" }),
  );
  expect(within(comments).queryByText("Video inside branch A")).toBeNull();
  const liveReply = message(peer, "one", "Later top-level comment", 6, [
    ["e", root.id, "", "reply"],
  ]);
  await act(async () => {
    traffic?.receive([liveReply]);
  });
  expect(
    await within(comments).findByText("Later top-level comment"),
  ).toBeVisible();
  expect(within(comments).queryByText("Video inside branch A")).toBeNull();
});

it("reveals a nested marker again after collapse and shows the new reply", async () => {
  const peer = keypair();
  const { user } = await setupReview({
    kind: "video",
    attachmentInReply: true,
    replies: (_viewer, root) => {
      const branch = message(peer, "one", "Feedback topic", 3, [
        ["e", root.id, "", "reply"],
      ]);
      const nestedMarker = message(
        peer,
        "one",
        "⏱ 0:15 — Nested timestamp",
        4,
        [
          ["e", root.id, "", "root"],
          ["e", branch.id, "", "reply"],
          ["buzz:media", "https://fixture.test/video.mp4"],
        ],
      );
      return [branch, nestedMarker];
    },
  });
  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const comments = await within(dialog).findByRole("complementary", {
    name: "Thread",
  });
  const video = dialog.querySelector("video");
  assert.exists(video);
  Object.defineProperty(video, "duration", {
    configurable: true,
    value: 60,
  });
  fireEvent.durationChange(video);

  expect(await within(comments).findByText("Feedback topic")).toBeVisible();
  expect(within(comments).queryByText("Nested timestamp")).toBeNull();

  // Clicking the marker expands the collapsed branch, selects and scrolls to the comment.
  const nestedMarkerButton = within(dialog).getByRole("button", {
    name: `Seek to 0:15, ${peer.pubkey.slice(0, 10)}`,
  });

  await user.click(nestedMarkerButton);
  const nested = await within(comments).findByText("Nested timestamp");
  expect(nested).toBeVisible();
  await user.click(
    within(comments).getByRole("button", { name: "Collapse 1 reply" }),
  );
  expect(within(comments).queryByText("Nested timestamp")).toBeNull();
  await user.click(nestedMarkerButton);
  expect(await within(comments).findByText("Nested timestamp")).toBeVisible();
  await typeAndSend(user, "Follow-up");
  expect(await within(comments).findByText("Follow-up")).toBeVisible();
});

it.each(["image", "media"])(
  "keeps the thread in place on Next %s within the same post",
  async (gallery) => {
    const peer = keypair();
    const nextUrl = "https://fixture.test/second.png";
    const { user } = await setupReview({
      kind: "image",
      extraRootTags: [
        ["imeta", `url ${nextUrl}`, "m image/png"],
        ...(gallery === "media"
          ? [["imeta", "url https://fixture.test/clip.mp4", "m video/mp4"]]
          : []),
      ],
      replies: (_, root) => [
        message(peer, "one", "Photo feedback", 2, [
          ["e", root.id, "", "reply"],
        ]),
      ],
    });
    const history = within(await screen.findByLabelText("Thread messages"));
    await history.findByText("Photo feedback");
    const post = history
      .getByText("image root")
      .closest<HTMLElement>("[data-message-id]");
    assert.exists(post);
    const scroll = vi.spyOn(post, "scrollIntoView");
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    try {
      await user.click(screen.getByRole("button", { name: `Next ${gallery}` }));
      expect(
        screen.getByRole("img", { name: "Attachment preview" }),
      ).toHaveAttribute("src", nextUrl);
      // The reader prepares the row on one frame and scrolls on the next.
      await act(() => vi.advanceTimersToNextFrame());
      await act(() => vi.advanceTimersToNextFrame());
    } finally {
      vi.useRealTimers();
    }
    expect(scroll).not.toHaveBeenCalled();
  },
);

it("reveals an image again after its branch is collapsed and keeps the addressed draft", async () => {
  const peer = keypair();
  const { user, publish } = await setupReview({
    kind: "image",
    replies: (_, root) => {
      const question = message(peer, "one", "Which version?", 2, [
        ["e", root.id, "", "reply"],
      ]);
      const topic = message(peer, "one", "Alternatives", 3, [
        ["e", root.id, "", "reply"],
      ]);
      const image = message(peer, "one", "Alternate crop", 4, [
        ["e", root.id, "", "root"],
        ["e", topic.id, "", "reply"],
        ["imeta", "url https://fixture.test/alternate.png", "m image/png"],
      ]);
      return [question, topic, image];
    },
  });
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const row = (await thread.findByText("Which version?")).closest<HTMLElement>(
    "[data-message-id]",
  );
  assert.exists(row);
  await user.hover(row);
  await user.click(within(row).getByRole("button", { name: "Reply" }));
  await user.type(thread.getByRole("textbox"), "Keep the original");
  expect(thread.queryByText("Alternate crop")).toBeNull();
  const next = screen.getByRole("button", { name: "Next image" });
  await user.click(next);
  expect(await thread.findByText("Alternate crop")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Previous image" }));
  await user.click(thread.getByRole("button", { name: "Collapse 1 reply" }));
  expect(thread.queryByText("Alternate crop")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Next image" }));
  expect(await thread.findByText("Alternate crop")).toBeVisible();
  await user.click(thread.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(publish).toHaveBeenCalled());
  const sent = publish.mock.calls.find(([event]) => event.kind === 9)?.[0];
  expect(sent?.content).toContain("Keep the original");
  expect(sent?.tags).toContainEqual(["e", row.dataset.messageId, "", "reply"]);
});

it("keeps a timed comment in place between gallery moves", async () => {
  const peer = keypair();
  const url = "https://fixture.test/other.mp4";
  const { user } = await setupReview({
    kind: "video",
    extraRootTags: [
      ["imeta", "url https://fixture.test/still.png", "m image/png"],
    ],
    replies: (_, root) => {
      const topic = message(peer, "one", "More clips", 2, [
        ["e", root.id, "", "reply"],
      ]);
      const clip = message(peer, "one", "Other clip", 3, [
        ["e", root.id, "", "root"],
        ["e", topic.id, "", "reply"],
        ["imeta", `url ${url}`, "m video/mp4"],
      ]);
      const note = message(peer, "one", "⏱ 0:21 — Check here", 4, [
        ["e", root.id, "", "reply"],
        ["buzz:media", url],
      ]);
      const last = message(peer, "one", "Last image", 5, [
        ["e", root.id, "", "root"],
        ["e", topic.id, "", "reply"],
        ["imeta", "url https://fixture.test/last.png", "m image/png"],
      ]);
      return [topic, clip, note, last];
    },
  });
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await user.click(await screen.findByRole("button", { name: "Next media" }));
  await screen.findByText("2 / 4");
  expect(thread.queryByText("Other clip")).toBeNull();
  await user.click(thread.getByRole("button", { name: "0:21" }));
  await screen.findByText("3 / 4");
  expect(thread.queryByText("Other clip")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Next media" }));
  expect(await thread.findByText("Last image")).toBeVisible();
});

it("reveals the next image’s branch after jumping to a video marker", async () => {
  const peer = keypair();
  const imageUrl = "https://fixture.test/gallery-second.png";
  const { user } = await setupReview({
    kind: "video",
    replies: (_viewer, root) => {
      const markerBranch = message(peer, "one", "Marker topic", 2, [
        ["e", root.id, "", "reply"],
      ]);
      const nestedMarker = message(
        peer,
        "one",
        "⏱ 0:12 — First video marker",
        3,
        [
          ["e", root.id, "", "root"],
          ["e", markerBranch.id, "", "reply"],
          ["buzz:media", "https://fixture.test/video.mp4"],
        ],
      );
      const imageBranch = message(peer, "one", "Image topic", 4, [
        ["e", root.id, "", "reply"],
      ]);
      const nestedImage = message(peer, "one", "Second gallery image", 5, [
        ["e", root.id, "", "root"],
        ["e", imageBranch.id, "", "reply"],
        ["imeta", `url ${imageUrl}`, "m image/png"],
      ]);
      return [markerBranch, nestedMarker, imageBranch, nestedImage];
    },
  });
  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const comments = await within(dialog).findByRole("complementary", {
    name: "Thread",
  });
  const video = dialog.querySelector("video");
  assert.exists(video);
  Object.defineProperty(video, "duration", { configurable: true, value: 60 });
  fireEvent.durationChange(video);

  await user.click(
    within(dialog).getByRole("button", {
      name: `Seek to 0:12, ${peer.pubkey.slice(0, 10)}`,
    }),
  );
  expect(await within(comments).findByText("First video marker")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Next media" }));
  expect(
    await within(comments).findByText("Second gallery image"),
  ).toBeVisible();
  expect(
    within(dialog).queryByRole("slider", { name: "Video timeline" }),
  ).toBeNull();
});

it("keeps a reading anchor and marker selection visible when their parents arrive later", async () => {
  const viewer = keypair();
  const peer = keypair();
  const relay = keypair();
  const videoUrl = "https://fixture.test/late-parent.mp4";
  const root = message(viewer, "one", "Root video", 1, [
    ["imeta", `url ${videoUrl}`, "m video/mp4"],
  ]);
  const anchorGrandparent = message(peer, "one", "Late anchor grandparent", 2, [
    ["e", root.id, "", "reply"],
  ]);
  const anchorParent = message(peer, "one", "Late anchor parent", 3, [
    ["e", root.id, "", "root"],
    ["e", anchorGrandparent.id, "", "reply"],
  ]);
  const nestedAnchor = message(peer, "one", "Nested anchor reply", 5, [
    ["e", root.id, "", "root"],
    ["e", anchorParent.id, "", "reply"],
  ]);
  const markerParent = message(peer, "one", "Late marker parent", 4, [
    ["e", root.id, "", "reply"],
  ]);
  const nestedMarker = message(peer, "one", "⏱ 0:20 — Late parent marker", 6, [
    ["e", root.id, "", "root"],
    ["e", markerParent.id, "", "reply"],
    ["buzz:media", videoUrl],
  ]);
  // Initial window omits both parents so both replies render top-level first.
  const events = [root, nestedAnchor, nestedMarker];
  let traffic: LiveCallbacks | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope: "https://relay.example",
      media: (url) => url,
      subscribe(callbacks) {
        traffic = callbacks;
        return { update() {}, retry() {}, dispose() {} };
      },
      async query(filters) {
        return (
          threadWindowQuery(
            { relay, scope: "https://relay.example", viewer: viewer.pubkey },
            filters,
            events,
          ) ??
          filters.flatMap((filter) => {
            if (filter.kinds?.includes(39002) || filter.kinds?.includes(39000))
              return [
                roster(relay, "one", [viewer.pubkey, peer.pubkey]),
                metadata(relay, "one", "One"),
              ];
            if (filter.ids)
              return events.filter((event) => filter.ids?.includes(event.id));
            return [];
          })
        );
      },
    },
    { outboxStorage: { load: () => [], save: () => {} } },
  );
  owners.push(owner);
  await owner.session.read([
    { kinds: [39002, 39000], "#d": ["one"], limit: 10 },
  ]);

  const thread = document.createElement("div");
  thread.dataset.messageScroller = "";
  thread.innerHTML = `<div data-message-id="${nestedAnchor.id}"></div>`;
  // The first row intersects the opener's viewport.
  const firstRow = thread.firstElementChild;
  assert.exists(firstRow);
  vi.spyOn(firstRow, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 20),
  );
  document.body.append(thread);
  const opener = document.createElement("button");
  thread.append(opener);
  const user = userEvent.setup();
  try {
    render(
      <MediaReviewViewer
        attachment={{ url: videoUrl, kind: "video" }}
        session={owner.session}
        scope="late-parent-reveal"
        channelId="one"
        channelName="One"
        messageId={root.id}
        initialTime={0}
        restoreFocus={{ current: opener }}
        onOpenLink={() => false}
        close={() => {}}
      />,
    );
    const dialog = await screen.findByRole("dialog", { name: "Video review" });
    const comments = await within(dialog).findByRole("complementary", {
      name: "Thread",
    });
    const video = dialog.querySelector("video");
    assert.exists(video);
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 60,
    });
    fireEvent.durationChange(video);

    expect(
      await within(comments).findByText("Nested anchor reply"),
    ).toBeVisible();
    await act(async () => {
      traffic?.receive([anchorParent, anchorGrandparent]);
    });
    expect(
      await within(comments).findByText("Late anchor grandparent"),
    ).toBeVisible();
    expect(within(comments).getByText("Nested anchor reply")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: /^Seek to 0:20,/ }),
    );
    await act(async () => {
      traffic?.receive([markerParent]);
    });
    expect(
      await within(comments).findByText("Late marker parent"),
    ).toBeVisible();
    expect(within(comments).getByText("Late parent marker")).toBeVisible();
  } finally {
    vi.restoreAllMocks();
    thread.remove();
  }
});

function installVirtualLayout(
  viewportHeight = 400,
  rowHeight = 64,
  background?: {
    thread: HTMLElement;
    anchorId: () => string;
  },
) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      if (this.closest("[inert]")) return 0;
      return 320;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      if (this.closest("[inert]")) return 0;
      if (this.hasAttribute("data-message-scroller")) return viewportHeight;
      return rowHeight;
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      const list = this.querySelector<HTMLOListElement>(
        "ol[data-total-top-level]",
      );
      const parsed = list ? Number.parseFloat(list.style.height) : 0;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : viewportHeight;
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const el = this as HTMLElement;
      if (background) {
        if (el === background.thread) return new DOMRect(0, 100, 320, 400);
        if (background.thread.contains(el)) {
          return el.dataset.messageId === background.anchorId()
            ? new DOMRect(0, 110, 320, 50)
            : new DOMRect(0, 0, 320, 50);
        }
      }
      const scroller = el.closest<HTMLElement>("[data-message-scroller]");
      if (el === scroller) return new DOMRect(0, 0, 320, viewportHeight);
      const scroll = scroller?.scrollTop ?? 0;
      const owner = el.closest<HTMLElement>("[data-owner]");
      if (owner) {
        const top = (Number.parseFloat(owner.style.top) || 0) - scroll;
        // Model the author/timestamp header sitting 28px above the action anchor
        // landmark used by `placeRow`.
        const bodyOffset = el.hasAttribute("data-message-action-anchor")
          ? 28
          : 0;
        return new DOMRect(0, top + bodyOffset, 320, rowHeight - bodyOffset);
      }
      if (el.tagName === "OL") {
        const height = Number.parseFloat(el.style.height) || 0;
        return new DOMRect(0, -scroll, 320, height);
      }
      return new DOMRect(0, 0, 320, 0);
    },
  );
}

it("opens a hidden comments drawer and jumps to an unmounted marker comment", async () => {
  installVirtualLayout(400, 64);
  const peer = keypair();
  const { user } = await setupReview({
    kind: "video",
    replies: (_viewer, root) => {
      const rows: RelayEvent[] = [];
      for (let i = 0; i < 140; i++) {
        rows.push(
          message(
            peer,
            "one",
            i === 120 ? "⏱ 0:30 — Hidden drawer target" : `Entry #${i}`,
            10 + i,
            [
              ["e", root.id, "", "reply"],
              ...(i === 120
                ? [["buzz:media", "https://fixture.test/video.mp4"]]
                : []),
            ],
          ),
        );
      }
      return rows;
    },
  });
  const resizeCallbacks: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const initialComments = await within(dialog).findByRole("region", {
    name: "Thread messages",
  });
  await waitFor(() =>
    expect(
      initialComments.querySelector('ol[data-total-top-level="140"]'),
    ).not.toBeNull(),
  );
  const video = dialog.querySelector("video");
  assert.exists(video);
  Object.defineProperty(video, "duration", { configurable: true, value: 60 });
  fireEvent.durationChange(video);

  // Hide the comments drawer, then click the marker for an unmounted comment.
  await user.click(within(dialog).getByRole("button", { name: "Hide thread" }));
  await user.click(
    within(dialog).getByRole("button", {
      name: `Seek to 0:30, ${peer.pubkey.slice(0, 10)}`,
    }),
  );
  await act(async () => {
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
  });
  const comments = await within(dialog).findByRole("region", {
    name: "Thread messages",
  });
  const target = await within(comments).findByText("Hidden drawer target");
  expect(target).toBeVisible();
  expect(comments.querySelectorAll("[data-owner]").length).toBeLessThan(50);
});

it("mounts and places an unmounted reading anchor when opening over a long thread", async () => {
  const peer = keypair();
  const thread = document.createElement("div");
  thread.dataset.messageScroller = "";
  const opener = document.createElement("button");
  thread.append(opener);
  document.body.append(thread);
  let anchorId = "";
  installVirtualLayout(400, 64, { thread, anchorId: () => anchorId });
  try {
    await setupReview({
      kind: "video",
      openComments: false,
      restoreFocus: { current: opener },
      replies: (_viewer, root) => {
        const rows = Array.from({ length: 140 }, (_, i) =>
          message(peer, "one", `Long reply #${i}`, 10 + i, [
            ["e", root.id, "", "reply"],
          ]),
        );
        const anchor = rows[120];
        assert.exists(anchor);
        anchorId = anchor.id;
        const anchorNode = document.createElement("div");
        anchorNode.dataset.messageId = anchorId;
        thread.prepend(anchorNode);
        return rows;
      },
    });
    const dialog = await screen.findByRole("dialog", { name: "Video review" });
    const comments = await within(dialog).findByRole("region", {
      name: "Thread messages",
    });
    expect(await within(comments).findByText("Long reply #120")).toBeVisible();
    expect(comments.scrollTop).toBeGreaterThan(0);
    // Aligns the outer comment wrapper (with author/timestamp) to the pane top,
    // rather than scrolling 28px past it to the inner action anchor.
    const anchorWrapper = comments.querySelector<HTMLElement>(
      `[data-message-id="${anchorId}"]`,
    );
    assert.exists(anchorWrapper);
    expect(
      Math.abs(
        anchorWrapper.getBoundingClientRect().top -
          comments.getBoundingClientRect().top,
      ),
    ).toBeLessThanOrEqual(1);
    expect(comments.querySelectorAll("[data-owner]").length).toBeLessThan(50);
  } finally {
    thread.remove();
  }
});

it("does not re-render comment rows on video playback ticks", async () => {
  let rowRenders = 0;
  const renderer = {
    id: "test-render-counter",
    key: "test/test-render-counter",
    pluginId: "test",
    revision: "1",
    title: "Render counter",
    matches: () => true,
    component({ message: row }: { message: { content: string } }) {
      rowRenders += 1;
      return <span>{row.content}</span>;
    },
  };
  const empty: readonly never[] = [];
  const renderers = [renderer] as const;
  const emptyReader = { snapshot: () => empty, subscribe: () => () => {} };
  const extensions: ConversationExtensions = {
    tools: emptyReader,
    inline: emptyReader,
    messages: { snapshot: () => renderers, subscribe: () => () => {} },
  };
  const peer = keypair();
  await setupReview({
    kind: "video",
    openComments: false,
    extensions,
    replies: (_viewer, root) =>
      Array.from({ length: 5 }, (_, i) =>
        message(peer, "one", `⏱ 0:0${i + 1} — Tick comment ${i}`, 10 + i, [
          ["e", root.id, "", "reply"],
          ["buzz:media", "https://fixture.test/video.mp4"],
        ]),
      ),
  });
  const dialog = await screen.findByRole("dialog", { name: "Video review" });
  const comments = await within(dialog).findByRole("region", {
    name: "Thread messages",
  });
  expect(await within(comments).findByText(/Tick comment 4/)).toBeVisible();
  const video = dialog.querySelector("video");
  assert.exists(video);
  Object.defineProperty(video, "duration", { configurable: true, value: 60 });
  fireEvent.durationChange(video);
  fireEvent.loadedMetadata(video);

  const baseline = rowRenders;
  expect(baseline).toBeGreaterThan(0);
  for (let t = 1; t <= 10; t++) {
    video.currentTime = t;
    fireEvent.timeUpdate(video);
  }
  const sidebar = within(dialog).getByRole("complementary", { name: "Thread" });
  expect(within(sidebar).getByText("00:10")).toBeVisible();
  expect(rowRenders).toBe(baseline);
});

it("keeps comment position when switching media after Retry with a selected comment", async () => {
  const peer = keypair();
  const thread = document.createElement("div");
  thread.dataset.messageScroller = "";
  const opener = document.createElement("button");
  thread.append(opener);
  document.body.append(thread);
  let anchorId = "";
  let fail = false;
  installVirtualLayout(400, 64, { thread, anchorId: () => anchorId });
  try {
    const { reconnect } = await setupReview({
      kind: "video",
      openComments: false,
      live: true,
      failQuery: () => fail,
      restoreFocus: { current: opener },
      extraRootTags: [
        ["imeta", "url https://fixture.test/second.png", "m image/png"],
      ],
      replies: (_viewer, root) => {
        const rows = Array.from({ length: 100 }, (_, i) =>
          message(
            peer,
            "one",
            i === 20 ? "⏱ 0:05 — Marker target" : `Long reply #${i}`,
            10 + i,
            [
              ["e", root.id, "", "reply"],
              ...(i === 20
                ? [["buzz:media", "https://fixture.test/video.mp4"]]
                : []),
            ],
          ),
        );
        const anchor = rows[80];
        assert.exists(anchor);
        anchorId = anchor.id;
        const anchorNode = document.createElement("div");
        anchorNode.dataset.messageId = anchorId;
        thread.prepend(anchorNode);
        return rows;
      },
    });
    const dialog = await screen.findByRole("dialog", { name: "Video review" });
    const comments = await within(dialog).findByRole("region", {
      name: "Thread messages",
    });
    expect(await within(comments).findByText("Long reply #80")).toBeVisible();
    const anchorTop = comments.scrollTop;
    expect(anchorTop).toBeGreaterThan(2000);

    const video = dialog.querySelector("video");
    assert.exists(video);
    Object.defineProperty(video, "duration", { configurable: true, value: 60 });
    fireEvent.durationChange(video);
    fireEvent.click(
      await within(dialog).findByRole("button", {
        name: `Seek to 0:05, ${peer.pubkey.slice(0, 10)}`,
      }),
    );
    expect(await within(comments).findByText(/Marker target/)).toBeVisible();
    const markerTop = comments.scrollTop;
    expect(markerTop).toBeLessThan(anchorTop - 1000);

    fail = true;
    await act(async () => reconnect());
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    fail = false;
    fireEvent.click(retry);
    const commentsAfterRetry = await within(dialog).findByRole("region", {
      name: "Thread messages",
    });
    expect(
      await within(commentsAfterRetry).findByText(/Marker target/),
    ).toBeVisible();
    const topAfterRetry = commentsAfterRetry.scrollTop;
    expect(topAfterRetry).toBeLessThan(anchorTop - 1000);

    fireEvent.click(within(dialog).getByRole("button", { name: "Next media" }));
    await waitFor(() =>
      expect(
        screen.getByRole("dialog", { name: "Image viewer" }),
      ).toBeVisible(),
    );
    expect(commentsAfterRetry.scrollTop).toBe(topAfterRetry);
    expect(within(commentsAfterRetry).getByText(/Marker target/)).toBeVisible();
  } finally {
    thread.remove();
  }
});
