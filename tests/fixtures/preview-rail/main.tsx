import { Context } from "@deepseek-ai/cordis";
import {
  type ReactNode,
  StrictMode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter/wght.css";
import "../../../src/shared/styles/globals.css";
import * as links from "../../../src/bundled/links";
import { LinkPreview } from "../../../src/bundled/link-previews/LinkPreview";
import { createLoader } from "../../../src/bundled/link-previews/loader";
import { wantsCard } from "../../../src/bundled/link-previews/safety";
import { VoiceNoteCard } from "../../../src/bundled/voice-notes/VoiceNoteCard";
import channelStyles from "../../../src/bundled/channels/Channels.module.css";
import { ConversationService } from "../../../src/features/conversation/service";
import type { HostPage } from "../../../src/features/host/service";
import { AudioAttachment } from "../../../src/features/messages/AudioAttachment";
import { ComposerAttachments } from "../../../src/features/messages/ComposerAttachments";
import { MessageRow } from "../../../src/features/messages/MessageRow";
import messageStyles from "../../../src/features/messages/Messages.module.css";
import type {
  Attachment,
  ChannelMessage,
} from "../../../src/features/relay/contracts";
import type { RelaySession } from "../../../src/features/relay/session";
import type { PluginModule } from "../../../src/plugins/api";
import { PluginRuntime } from "../../../src/plugins/runtime";
import { Button } from "../../../src/shared/design-system/ui/Button";
import { Dialog } from "../../../src/shared/design-system/ui/Dialog";
import { Select } from "../../../src/shared/design-system/ui/Select";
import { ToastProvider } from "../../../src/shared/design-system/ui/Toast";
import { draft } from "../attachment-playground/data";
import {
  type Scenario,
  clip,
  files,
  media,
  photos,
  scenarios,
  voice,
} from "./data";
import {
  accessory,
  pluginCards,
  pluginLinks,
  replay,
  statusUpdate,
  trackerChip,
} from "./plugins";
import { MessageRail, type Slots } from "./rail";
import "./styles.css";

// Fake page reader for the bundled web card: no network.
const pages: Record<string, HostPage["preview"]> = {
  "https://news.example.com/launch": {
    siteName: "Example News",
    title: "Buzz ships link previews",
    description: "Messages now show a card for each page they link to.",
    image: "https://img.example.com/wide.png",
  },
  "https://bare.example.org/": { title: "Bare page" },
  "https://quiet.example.org/": { title: "Quiet page" },
};
const host = {
  readPage: async (url: string): Promise<HostPage> => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return {
      status: 200,
      preview: pages[url] ?? {
        siteName: new URL(url).hostname,
        title: `Page at ${new URL(url).hostname}`,
        description: "A page with something to say.",
      },
    };
  },
  requestBytes: async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const canvas = new OffscreenCanvas(1200, 630);
    const draw = canvas.getContext("2d");
    if (draw) {
      const fill = draw.createLinearGradient(0, 0, 1200, 630);
      fill.addColorStop(0, "#5b8def");
      fill.addColorStop(1, "#c86dd7");
      draw.fillStyle = fill;
      draw.fillRect(0, 0, 1200, 630);
    }
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return {
      status: 200,
      headers: { "content-type": "image/png" },
      body: new Uint8Array(await blob.arrayBuffer()),
    };
  },
};

const web: PluginModule = {
  inject: ["conversation"],
  apply(ctx) {
    const loader = createLoader(host as never);
    ctx.effect(() => () => loader.stop());
    ctx.conversation.registerLinkPreview({
      id: "web",
      title: "Web page preview",
      matches: wantsCard,
      order: 100,
      drafts: true,
      component: (props) => <LinkPreview {...props} loader={loader} />,
    });
  },
};
const fixture: PluginModule = {
  inject: ["conversation"],
  apply(ctx) {
    ctx.conversation.registerAttachment({
      id: "voice",
      title: "Voice note",
      matches: (a) => a.voiceNote === true,
      component: ({ attachment, source, onRemove }) => (
        <VoiceNoteCard
          source={source}
          duration={attachment.duration ?? 0}
          waveform={attachment.waveform ?? []}
          {...(onRemove ? { onRemove } : {})}
        />
      ),
    });
    for (const card of pluginCards) ctx.conversation.registerAttachment(card);
    for (const card of pluginLinks) ctx.conversation.registerLinkPreview(card);
    ctx.conversation.registerAccessory(accessory);
    ctx.conversation.registerMessage(statusUpdate);
    ctx.conversation.registerLink(trackerChip);
  },
};
const modules: Record<string, PluginModule> = {
  "buzz.links": links,
  "buzz.web-previews": web,
  "fixture.cards": fixture,
};
const root = new Context();
const runtime = new PluginRuntime(
  root,
  async (plugin) => modules[plugin.manifest.id] ?? links,
);
const conversation = new ConversationService(root);
runtime.reconcile(
  Object.keys(modules).map((id) => ({
    manifest: { id, name: id, apiVersion: 1 as const },
    enabled: true,
    source: "bundled" as const,
    revision: "1",
    previous: null,
    reloadable: false,
    error: null,
  })),
);
// The proposed rows draw link cards in the rail, not under the bubble.
const withoutPreviews = Object.create(conversation, {
  linkPreviews: { value: undefined },
}) as ConversationService;

const author = "a".repeat(64);
const profiles = new Map([[author, { name: "Morgan" }]]);
const emoji = { status: "ready", entries: [] };
const typing: readonly never[] = [];
const directory = { status: "ready", channels: [] };
const session = {
  messages: {},
  outbox: { supports: () => true },
  emoji: {
    snapshot: () => emoji,
    subscribe: () => () => {},
    ensure: async () => {},
  },
  typing: { snapshot: () => typing, subscribe: () => () => {} },
  presence: {
    status: () => "unknown",
    limited: () => false,
    subscribe: () => () => {},
  },
  channels: {
    list: () => directory,
    subscribeList: () => () => {},
  },
  profiles: {
    snapshot: () => profiles,
    subscribe: () => () => {},
    ensure: async () => {},
  },
  media: () => undefined,
} as unknown as RelaySession;

const row = (
  scenario: Scenario,
  attachments: readonly Attachment[],
): ChannelMessage => ({
  id: scenario.id,
  channelId: "rail",
  authorId: author,
  createdAt: 1789290300,
  content: scenario.text,
  mentions: [],
  participants: [],
  attachments: [...attachments],
  reactions: (scenario.reactions ?? []).map((content, i) => ({
    content,
    events: [{ id: `${scenario.id}-${i}`, authorId: author }],
  })),
  replyCount: scenario.replies ?? 0,
});

type Viewer = { items: readonly Attachment[]; index: number };
const isMedia = (a: Attachment) => a.kind === "image" || a.kind === "video";

/** Draws a message row, then puts `extra` where the row's attachments go. */
function Row({ children, extra }: { children: ReactNode; extra: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setTarget(
      frame.current?.querySelector(`.${messageStyles.messagePayload}`) ??
        frame.current,
    );
  }, []);
  return (
    <div ref={frame}>
      {children}
      {target && extra ? createPortal(extra, target) : null}
    </div>
  );
}

function Today({
  scenario,
  open,
}: {
  scenario: Scenario;
  open(viewer: Viewer): void;
}) {
  // A sent row plays audio only from the relay's media source, so the
  // fixture mounts the same players itself, where the row would.
  const sounds = scenario.attachments.filter((a) => a.kind === "audio");
  const rest = scenario.attachments.filter((a) => a.kind !== "audio");
  const gallery = rest.filter(isMedia);
  return (
    <Row
      extra={
        sounds.length ? (
          <div className="today-sounds">
            {sounds.map((a) => {
              const source = media(a.url) ?? "";
              return a.voiceNote ? (
                <VoiceNoteCard
                  key={a.url}
                  source={source}
                  duration={a.duration ?? 0}
                  waveform={a.waveform ?? []}
                />
              ) : (
                <AudioAttachment key={a.url} attachment={a} source={source} />
              );
            })}
          </div>
        ) : null
      }
    >
      <conversation.ui.Message
        row={row(scenario, rest)}
        session={session}
        scope={`https://rail.example:${author}`}
        profile={{ name: "Morgan" }}
        media={media}
        onOpenLink={() => true}
        canOpenLink={() => true}
        onOpenMediaReview={(_id, attachment) =>
          open({
            items: gallery,
            index: Math.max(
              0,
              gallery.findIndex((a) => a.url === attachment.url),
            ),
          })
        }
        day={false}
        retry={undefined}
      />
    </Row>
  );
}

function Proposed({
  scenario,
  open,
  slots,
}: {
  scenario: Scenario;
  open(viewer: Viewer): void;
  slots: Slots;
}) {
  return (
    <Row
      extra={
        <MessageRail
          content={scenario.text}
          attachments={scenario.attachments}
          messageId={scenario.id}
          renderers={conversation.attachments}
          linkPreviews={conversation.linkPreviews}
          media={media}
          onOpenMedia={(items, index) => open({ items, index })}
          onOpenLink={() => true}
          slots={slots}
        />
      }
    >
      <MessageRow
        row={row(scenario, [])}
        session={session}
        scope={`https://rail.example:${author}`}
        profile={{ name: "Morgan" }}
        media={media}
        onOpenLink={() => true}
        canOpenLink={() => true}
        day={false}
        retry={undefined}
        extensions={withoutPreviews}
      />
    </Row>
  );
}

const drafts = [
  {
    id: "composer-photos",
    title: "Composer: photos only",
    note: "The composer always uses the small rail, so it keeps a steady height. The sent message is large.",
    attachments: [photos.landscape, photos.portrait, clip],
  },
  {
    id: "composer-mixed",
    title: "Composer: photo, file and voice note",
    note: "Mixed, so small. Remove buttons sit on each item.",
    attachments: [photos.square, files.pdf, voice],
  },
];

function Draft({
  attachments,
  slots,
  open,
}: {
  attachments: readonly Attachment[];
  slots: Slots;
  open(viewer: Viewer): void;
}) {
  const [today, setToday] = useState(() =>
    attachments.map((attachment) =>
      draft({ label: attachment.url, attachment }),
    ),
  );
  const [proposed, setProposed] = useState(attachments);
  return (
    <div className="compare">
      <section aria-label="Today">
        <h4 className="text-caption text-subtle">Today</h4>
        <div className={messageStyles.composer}>
          <div className={messageStyles.composerContent}>
            <ComposerAttachments
              items={today}
              media={media}
              renderers={conversation.attachments}
              disabled={false}
              remove={(id) => setToday((xs) => xs.filter((x) => x.id !== id))}
            />
            <p className="text-body text-subtle">Message #design</p>
          </div>
        </div>
      </section>
      <section aria-label="Proposed">
        <h4 className="text-caption text-subtle proposed">Proposed</h4>
        <div className={messageStyles.composer}>
          <div className={messageStyles.composerContent}>
            <MessageRail
              content=""
              attachments={proposed}
              renderers={conversation.attachments}
              linkPreviews={conversation.linkPreviews}
              media={media}
              onOpenMedia={(items, index) => open({ items, index })}
              onOpenLink={() => true}
              onRemove={(url) =>
                setProposed((xs) => xs.filter((x) => x.url !== url))
              }
              slots={slots}
              size="small"
            />
            <p className="text-body text-subtle">Message #design</p>
          </div>
        </div>
      </section>
    </div>
  );
}

function MediaReviewStandIn({
  viewer,
  close,
  move,
}: {
  viewer: Viewer | undefined;
  close(): void;
  move(index: number): void;
}) {
  const item = viewer?.items[viewer.index];
  return (
    <Dialog
      open={!!item}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={
        viewer
          ? `Media Review · ${viewer.index + 1} of ${viewer.items.length}`
          : ""
      }
      description="Stand-in for Media Review: every photo and video in the message, in order."
      actions={
        viewer && (
          <>
            <Button
              disabled={viewer.index === 0}
              onClick={() => move(viewer.index - 1)}
            >
              Previous
            </Button>
            <Button
              disabled={viewer.index === viewer.items.length - 1}
              onClick={() => move(viewer.index + 1)}
            >
              Next
            </Button>
          </>
        )
      }
    >
      {item &&
        (item.kind === "video" ? (
          <video
            className="viewer-media"
            src={media(item.url)}
            controls
            autoPlay
            muted
          />
        ) : (
          <img className="viewer-media" src={media(item.url)} alt={item.name} />
        ))}
    </Dialog>
  );
}

const groups = [
  "All",
  "Outside the rail",
  "Media",
  "Files",
  "Links",
  "Mixed",
  "Audio",
  "Plugins",
  "Composer",
];

const params = new URLSearchParams(location.search);

function Page() {
  const [theme, setTheme] = useState(params.get("theme") ?? "light");
  const [width, setWidth] = useState(params.get("column") ?? "wide");
  const [slots, setSlots] = useState<Slots>(
    (["fixed", "declared", "animate", "grow"] as const).find(
      (value) => value === params.get("slots"),
    ) ?? "declared",
  );
  const [group, setGroup] = useState(params.get("show") ?? "All");
  const [viewer, setViewer] = useState<Viewer>();
  document.documentElement.dataset.colorMode = theme;
  document.documentElement.classList.toggle("dark", theme === "dark");
  const shown = scenarios.filter((s) => group === "All" || s.group === group);
  return (
    <main className={`${channelStyles.root} page`} data-width={width}>
      <header className="page-header">
        <h1 className="text-title">Preview rail</h1>
        <p className="text-body text-subtle">
          Each case shows today's message beside a prototype rail: attachments
          first, then link cards, in one row that scrolls sideways. Large when
          everything is a photo or video, small otherwise. Plugin cards are
          fictional, one per sizing behavior real plugins show.
        </p>
        <div className="controls">
          <Choice
            label="Show"
            value={group}
            values={groups}
            change={setGroup}
          />
          <Choice
            label="Theme"
            value={theme}
            values={["light", "dark"]}
            change={setTheme}
          />
          <Choice
            label="Column"
            value={width}
            values={["wide", "narrow"]}
            change={setWidth}
          />
          <Choice
            label="Plugin slots"
            value={slots}
            values={["declared", "animate", "fixed", "grow"]}
            change={(value) => setSlots(value as Slots)}
          />
          <Button size="sm" onClick={replay.run}>
            Replay loading
          </Button>
        </div>
      </header>
      {shown.map((scenario) => (
        <article key={scenario.id} className="case" id={scenario.id}>
          <h2 className="text-label">
            <span className="text-subtle">{scenario.group} · </span>
            {scenario.title}
          </h2>
          <p className="text-body-sm text-subtle">{scenario.note}</p>
          <div className="compare">
            <section aria-label="Today">
              <h3 className="text-caption text-subtle">Today</h3>
              <Today scenario={scenario} open={setViewer} />
            </section>
            <section aria-label="Proposed">
              <h3 className="text-caption text-subtle proposed">Proposed</h3>
              <Proposed scenario={scenario} open={setViewer} slots={slots} />
            </section>
          </div>
        </article>
      ))}
      {(group === "All" || group === "Composer") &&
        drafts.map((d) => (
          <article key={d.id} className="case" id={d.id}>
            <h2 className="text-label">{d.title}</h2>
            <p className="text-body-sm text-subtle">{d.note}</p>
            <Draft attachments={d.attachments} slots={slots} open={setViewer} />
          </article>
        ))}
      <MediaReviewStandIn
        viewer={viewer}
        close={() => setViewer(undefined)}
        move={(index) => setViewer((v) => v && { ...v, index })}
      />
    </main>
  );
}

function Choice({
  label,
  value,
  values,
  change,
}: {
  label: string;
  value: string;
  values: readonly string[];
  change(value: string): void;
}) {
  return (
    <Select
      label={label}
      value={value}
      onValueChange={change}
      groups={[{ label, options: values.map((v) => ({ value: v, label: v })) }]}
    />
  );
}

const mount = document.getElementById("root");
if (!mount) throw new Error("Missing root");
createRoot(mount).render(
  <StrictMode>
    <ToastProvider>
      <Page />
    </ToastProvider>
  </StrictMode>,
);
