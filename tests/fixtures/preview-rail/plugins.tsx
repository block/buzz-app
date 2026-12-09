import { useEffect, useState, useSyncExternalStore } from "react";
import type {
  AttachmentRenderer,
  AttachmentRendererProps,
  ComposerAccessory,
  ComposerAccessoryProps,
  LinkRenderer,
  MessageRenderer,
  LinkPreviewProps,
  LinkPreviewRenderer,
} from "../../../src/features/conversation/contracts";
import { Button } from "../../../src/shared/design-system/ui/Button";

// Fictional plugins, one per sizing behavior that real attachment plugins show.

let replays = 0;
const listeners = new Set<() => void>();
export const replay = {
  run() {
    replays += 1;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => replays,
};

function RoomCard() {
  return (
    <div className="plugin-card">
      <span className="plugin-avatar" aria-hidden="true">
        DS
      </span>
      <span className="plugin-lines">
        <strong className="text-body-strong">Design sync room</strong>
        <span className="text-body-sm text-subtle">3 people in the room</span>
      </span>
      <Button size="sm">Join</Button>
    </div>
  );
}

/** Wraps the host's file card and adds an excerpt that opens under it. */
function Snippet({ attachment, source, FileCard }: AttachmentRendererProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="plugin-stack">
      {FileCard && (
        <FileCard
          attachment={attachment}
          source={source}
          onOpenLink={() => true}
        />
      )}
      <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
        {open ? "Hide excerpt" : "Show excerpt"}
      </Button>
      {open && (
        <pre className="plugin-excerpt text-body-sm">
          {
            "# Launch notes\n\n- Ship the rail behind a flag\n- Media first, then cards\n- Composer uses the same rail\n- Measure jank before and after\n- Plugins declare a size"
          }
        </pre>
      )}
    </div>
  );
}

function Ticket() {
  return (
    <TicketBody key={useSyncExternalStore(replay.subscribe, replay.get)} />
  );
}
function TicketBody() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLoaded(true), 1500);
    return () => clearTimeout(timer);
  }, []);
  if (!loaded)
    return (
      <div className="plugin-card">
        <span className="text-body-sm text-subtle">Loading ticket 482…</span>
      </div>
    );
  return (
    <div className="plugin-card plugin-stack">
      <span className="plugin-row">
        <strong className="text-body-strong">
          482 · Export fails on Safari
        </strong>
        <span className="plugin-pill text-caption">In progress</span>
      </span>
      <span className="text-body-sm text-subtle">
        Exports over 10 MB stop at 99% and never download. Seen by three
        customers this week; repro steps in the thread.
      </span>
      <span className="text-caption text-subtle">
        Assigned to Sam · Due Fri
      </span>
    </div>
  );
}

function Poll() {
  const [vote, setVote] = useState<string>();
  return (
    <div className="plugin-card plugin-stack">
      <strong className="text-body-strong">Where should we get lunch?</strong>
      {["Tacos", "Noodles", "Salad bar"].map((option) => (
        <Button
          key={option}
          size="sm"
          variant={vote === option ? "prominent" : "subtle"}
          onClick={() => setVote(option)}
        >
          {option}
        </Button>
      ))}
      <span className="text-caption text-subtle">
        {vote ? "13 votes · you voted" : "12 votes"}
      </span>
    </div>
  );
}

const entry = (
  id: string,
  title: string,
  mime: string,
  Component: (props: AttachmentRendererProps) => React.ReactNode,
  size?: "large",
) => ({
  ...(size ? { size } : {}),
  id,
  key: `fixture/${id}`,
  pluginId: "fixture",
  revision: "1",
  title,
  matches: (attachment: { mime?: string | undefined }) =>
    attachment.mime === mime,
  component: (props: AttachmentRendererProps) => <Component {...props} />,
});

export const pluginCards = [
  entry("room", "Room card", "application/vnd.example.room", RoomCard),
  entry("snippet", "Markdown excerpt", "text/markdown", Snippet),
  entry("ticket", "Ticket", "application/vnd.example.ticket", Ticket, "large"),
  entry("poll", "Poll", "application/vnd.example.poll", Poll, "large"),
] satisfies (AttachmentRenderer & Record<string, unknown>)[];

function BuildCard({ report }: LinkPreviewProps) {
  useEffect(() => report?.("found"), [report]);
  return (
    <div className="plugin-card plugin-build">
      <span className="plugin-lines">
        <span className="plugin-row">
          <strong className="text-body-strong">web-app · main #1234</strong>
          <span className="plugin-pill text-caption">Passed</span>
        </span>
        <span className="text-body-sm text-subtle">
          412 tests · 6m 12s · deployed to staging
        </span>
      </span>
    </div>
  );
}

/** Claims a link only to stop the web card; draws nothing. */
function Suppressor() {
  return null;
}

function Approval({ report }: LinkPreviewProps) {
  useEffect(() => report?.("found"), [report]);
  return (
    <div className="plugin-card plugin-stack">
      <strong className="text-body-strong">Flag change needs approval</strong>
      <span className="text-body-sm text-subtle">
        new-checkout · production · 10% → 50%
      </span>
      <label className="plugin-field text-body-sm">
        Environment
        <select defaultValue="production">
          <option>production</option>
          <option>staging</option>
        </select>
      </label>
      <span className="plugin-row">
        <Button size="sm" variant="prominent">
          Approve
        </Button>
        <Button size="sm">Decline</Button>
      </span>
    </div>
  );
}

const link = (
  id: string,
  title: string,
  host: string,
  component: (props: LinkPreviewProps) => React.ReactNode,
  size?: "large",
) => ({
  ...(size ? { size } : {}),
  id,
  key: `fixture/${id}`,
  pluginId: "fixture",
  revision: "1",
  title,
  order: 50,
  matches: (url: string) => new URL(url).host === host,
  component,
});

export const pluginLinks = [
  link("build", "Build card", "ci.example.com", BuildCard),
  link("suppress", "Quiet links", "quiet.example.net", Suppressor),
  link("approval", "Approval form", "approvals.example.com", Approval, "large"),
] satisfies (LinkPreviewRenderer & Record<string, unknown>)[];

/** Beside reactions and the thread summary, on the one message it suggests for. */
function Suggestion({ message }: ComposerAccessoryProps) {
  if (message?.id !== "accessory") return null;
  return (
    <span className="plugin-accessory">
      <span className="text-caption text-subtle">Suggested</span>
      <Button size="sm">Create ticket</Button>
      <Button size="sm" variant="ghost">
        Open in reader
      </Button>
    </span>
  );
}
export const accessory = {
  id: "suggest",
  title: "Suggestions",
  placement: "message",
  component: Suggestion,
} satisfies ComposerAccessory;

/** Draws the whole message, in place of the bubble. */
function StatusUpdate() {
  return (
    <div className="plugin-card plugin-stack plugin-body">
      <span className="plugin-row">
        <strong className="text-body-strong">Weekly status</strong>
        <span className="plugin-pill text-caption">On track</span>
      </span>
      <span className="text-body-sm">
        Export fix shipped to everyone. Preview rail demo is up for review.
      </span>
      <span className="text-caption text-subtle">Next: plugin sizes</span>
    </div>
  );
}
export const statusUpdate = {
  id: "status",
  title: "Status update",
  matches: (message) => message.id === "full-body",
  ownsSurface: true,
  component: StatusUpdate,
} satisfies MessageRenderer;

export const trackerChip = {
  id: "tracker",
  title: "Tracker links",
  matches: (url) => new URL(url).host === "tracker.example.com",
  component: ({ url }) => (
    <span className="plugin-chip text-body-sm">
      #{url.split("/").pop()} Export fails on Safari
    </span>
  ),
} satisfies LinkRenderer;
