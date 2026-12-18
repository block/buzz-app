// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  AttachmentRenderer,
  FileCardProps,
} from "../../features/conversation/contracts";
import type { Panel, PanelProps } from "../../features/panels/service";
import type { ChannelMessage } from "../../features/relay/contracts";
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import { bundledPlugins } from "..";
import { apply } from "./index";
import { fileTarget } from "./target";
import { Viewer } from "./Viewer";

/** jsdom lays nothing out, so nothing is ever in view or resized. */
class Unobserved {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", Unobserved);
  vi.stubGlobal("ResizeObserver", Unobserved);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ORIGIN = "https://relay.example.org";
const MEDIA = `${ORIGIN}/media/${"b".repeat(64)}`;
const proxied = (url: string) =>
  `/api/relay/media?url=${encodeURIComponent(url)}`;

function setup() {
  const snapshot = {
    status: "ready",
    generation: 1,
    origin: ORIGIN,
    session: { media: vi.fn((url: string) => proxied(url)) },
  };
  const ctx = {
    relay: { snapshot: () => snapshot, subscribe: () => () => {} },
    conversation: { registerAttachment: vi.fn() },
    panels: { register: vi.fn() },
  };
  apply(ctx as unknown as Parameters<typeof apply>[0]);
  const panel: Panel = ctx.panels.register.mock.calls[0]?.[0];
  const renderer: AttachmentRenderer =
    ctx.conversation.registerAttachment.mock.calls[0]?.[0];
  return { panel, renderer, snapshot };
}

it("is bundled off by default", () => {
  const entry = bundledPlugins.find(
    (plugin) => plugin.manifest.id === "buzz.file-viewer",
  );
  expect(entry?.enabledByDefault).toBe(false);
});

it("claims readable community files at a yielding order", () => {
  const { panel, renderer } = setup();
  expect(panel.order).toBe(100);
  expect(renderer.order).toBe(100);
  expect(panel.matches(fileTarget({ url: MEDIA, name: "a.md" }))).toBe(true);
  expect(panel.matches(fileTarget({ url: MEDIA, name: "a.zip" }))).toBe(false);
  expect(panel.matches("https://example.org/a.md")).toBe(false);
  const file = { url: MEDIA, kind: "file", name: "plan.pdf" } as const;
  expect(renderer.matches(file)).toBe(true);
  expect(renderer.matches({ ...file, name: "a.zip" })).toBe(false);
  expect(renderer.matches({ ...file, kind: "image" })).toBe(false);
  expect(
    renderer.matches({ ...file, url: "https://elsewhere.example.org/media/x" }),
  ).toBe(false);
});

it("opens the viewer from a message's file card", async () => {
  const { renderer } = setup();
  const seen: FileCardProps[] = [];
  const HostFileCard: ComponentType<FileCardProps> = (props) => {
    seen.push(props);
    return (
      <button type="button" onClick={props.onPreview}>
        Preview
      </button>
    );
  };
  const open = vi.fn(() => true);
  const attachment = {
    url: MEDIA,
    kind: "file",
    name: "plan.md",
    mime: "text/markdown",
  } as const;
  const Card = renderer.component;
  render(
    <Card
      attachment={attachment}
      message={{ createdAt: 1_700_000_000 } as ChannelMessage}
      source={proxied(MEDIA)}
      placement="message"
      FileCard={HostFileCard}
      open={open}
      canOpen={() => true}
    />,
  );
  expect(seen.at(-1)?.typeLabel).toBe("Markdown");
  await userEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(open).toHaveBeenCalledWith(
    fileTarget({ ...attachment, time: 1_700_000_000 }),
  );

  cleanup();
  render(
    <Card
      attachment={attachment}
      source={proxied(MEDIA)}
      placement="composer"
      FileCard={HostFileCard}
      open={open}
      canOpen={() => true}
    />,
  );
  expect(seen.at(-1)?.onPreview).toBeUndefined();
});

function renderPanel(
  panel: Panel,
  target: string,
  context?: PanelProps["context"],
) {
  const Component = panel.component;
  const props: PanelProps = { target, close: () => {}, context };
  return render(<Component {...props} />, { wrapper: ToastProvider });
}

it("renders a shared Markdown file through the host's safe Markdown", async () => {
  const { panel } = setup();
  const fetcher = vi.fn(
    async () =>
      new Response(
        "# Plan\n\n- [x] ship\n\n<script>alert(1)</script>\n\n[Risks](#risks)\n\n## Risks\n\nNone.\n",
      ),
  );
  vi.stubGlobal("fetch", fetcher);
  const context = {
    channelId: "channel",
    canOpen: () => true,
    open: vi.fn(() => true),
  };
  renderPanel(panel, fileTarget({ url: MEDIA, name: "plan.md" }), context);
  expect(
    await screen.findByRole("heading", { name: "Plan", level: 1 }),
  ).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith(proxied(MEDIA), expect.anything());
  expect(document.querySelector("script")).toBeNull();
  expect(screen.getByRole("checkbox")).toBeChecked();
  expect(
    screen.getByText(/Markdown · 1 min read · \d+ words/),
  ).toBeInTheDocument();

  // A `#` link goes to its heading in the file instead of opening anything.
  await userEvent.click(screen.getByRole("link", { name: "Risks" }));
  const { contexts } = vi.mocked(Element.prototype.scrollIntoView).mock;
  expect(contexts).toHaveLength(1);
  expect(contexts[0]).toBe(
    screen.getByRole("heading", { name: "Risks", level: 2 }),
  );
  expect(context.open).not.toHaveBeenCalled();
});

it("saves Markdown images with their channel, and draws none without one", async () => {
  const photo = `${ORIGIN}/media/${"c".repeat(64)}.png`;
  const markdown = fileTarget({ url: MEDIA, name: "pictures.md" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(`# Pictures\n\n![Team photo](${photo})\n`)),
  );
  const { panel, snapshot } = setup();
  const context = { channelId: "general", canOpen: () => true, open: vi.fn() };
  renderPanel(panel, markdown, context);
  expect(await screen.findByRole("img", { name: "Team photo" })).toBeVisible();
  expect(snapshot.session.media).toHaveBeenCalledWith(
    photo,
    undefined,
    "general",
  );
  expect(snapshot.session.media).toHaveBeenCalledWith(
    MEDIA,
    undefined,
    "general",
  );
  cleanup();

  renderPanel(panel, markdown);
  expect(
    await screen.findByRole("heading", { name: "Pictures", level: 1 }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("img", { name: "Team photo" })).toBeNull();
  expect(screen.getByText("Team photo")).toBeInTheDocument();
});

it("draws community images up to the preview limit and the rest as alt text", async () => {
  const photo = `${ORIGIN}/media/${"c".repeat(64)}.png`;
  const pictures = [
    "![Remote chart](https://example.org/chart.png)",
    ...Array.from({ length: 51 }, (_, i) => `![Photo ${i + 1}](${photo})`),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(pictures.join("\n\n"))),
  );
  const { panel } = setup();
  const context = { channelId: "general", canOpen: () => true, open: vi.fn() };
  renderPanel(panel, fileTarget({ url: MEDIA, name: "gallery.md" }), context);
  expect(await screen.findByText("Photo 50")).toBeVisible();
  expect(screen.getByText("Remote chart")).toBeVisible();
  expect(screen.getAllByRole("img")).toHaveLength(49);
});

it("shows a part whose table would expand past the cell limit as plain text", async () => {
  const wide = `|${" a |".repeat(200)}\n|${" - |".repeat(200)}\n${"| x |\n".repeat(60)}`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(wide)),
  );
  const { panel } = setup();
  renderPanel(panel, fileTarget({ url: MEDIA, name: "wide.md" }));
  expect(await screen.findByRole("note")).toHaveTextContent(
    "This part is too large to format, so it shows as plain text.",
  );
  expect(screen.queryByRole("table")).toBeNull();
});

it("goes to an encoded footnote and back to its reference", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("A claim.[^é]\n\n[^é]: The source.\n")),
  );
  const { panel } = setup();
  renderPanel(panel, fileTarget({ url: MEDIA, name: "notes.md" }));
  const scrolled = () =>
    vi.mocked(Element.prototype.scrollIntoView).mock.contexts.at(-1);
  await userEvent.click(await screen.findByRole("link", { name: "1" }));
  expect(scrolled()).toBe(document.getElementById("user-content-fn-%C3%A9"));
  await userEvent.click(
    screen.getByRole("link", { name: /Back to reference/ }),
  );
  expect(scrolled()).toBe(document.getElementById("user-content-fnref-%C3%A9"));
});

it("opens a link beside the file, keeping the file's tab", async () => {
  const link = "https://github.com/block/buzz-app/pull/1";
  vi.stubGlobal("fetch", async () => new Response(`[The PR](${link})\n`));
  const { panel } = setup();
  const context = {
    channelId: "general",
    canOpen: () => true,
    open: vi.fn(() => true),
    push: vi.fn(() => true),
  };
  renderPanel(panel, fileTarget({ url: MEDIA, name: "notes.md" }), context);
  await userEvent.click(await screen.findByRole("link", { name: "The PR" }));
  expect(context.push).toHaveBeenCalledWith(link);
  expect(context.open).not.toHaveBeenCalled();
});

it("refuses files from outside the community without fetching", () => {
  const { panel } = setup();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  renderPanel(
    panel,
    fileTarget({ url: "https://elsewhere.example.org/media/x", name: "a.md" }),
  );
  expect(
    screen.getByText("Only files shared in this community open here."),
  ).toBeInTheDocument();
  expect(fetcher).not.toHaveBeenCalled();
});

it("shows CSV as a table and plain text as written", async () => {
  const csv = fileTarget({ url: MEDIA, name: "rows.csv" });
  const { panel } = setup();
  vi.stubGlobal("fetch", async () => new Response('name,note\nAda,"a, b"\n'));
  renderPanel(panel, csv);
  expect(
    await screen.findByRole("columnheader", { name: "note" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "a, b" })).toBeInTheDocument();
  cleanup();
  vi.stubGlobal("fetch", async () => new Response("fn main() {}\n<b>x</b>"));
  renderPanel(panel, fileTarget({ url: MEDIA, name: "main.rs" }));
  const code = await screen.findByText("fn", { selector: "code span" });
  expect(code.closest("code")).toHaveTextContent("fn main() {} <b>x</b>");
  expect(screen.getByText("Text · 2 lines")).toBeInTheDocument();
  expect(document.querySelector("b")).toBeNull();
});

it("explains a file that is too large or fails to load", async () => {
  const file = { url: MEDIA, name: "huge.txt", format: "text" } as const;
  render(
    <Viewer
      file={file}
      source="/media"
      openLink={() => false}
      fetcher={async () =>
        new Response("x", { headers: { "content-length": String(1e9) } })
      }
    />,
    { wrapper: ToastProvider },
  );
  expect(await screen.findByText(/open up to 20 MB/)).toBeInTheDocument();
  cleanup();
  render(
    <Viewer
      file={file}
      source="/media"
      openLink={() => false}
      fetcher={async () => new Response("", { status: 500 })}
    />,
    { wrapper: ToastProvider },
  );
  expect(await screen.findByText(/couldn't be loaded/)).toBeInTheDocument();
});

it("tries a failed file again without closing its tab", async () => {
  const file = { url: MEDIA, name: "notes.txt", format: "text" } as const;
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(new Response("back online"));
  render(
    <Viewer
      file={file}
      source="/media"
      openLink={() => false}
      fetcher={fetcher}
    />,
    { wrapper: ToastProvider },
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Try again" }),
  );
  expect(await screen.findByText("back online")).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("offers no retry for a file that is too large", async () => {
  render(
    <Viewer
      file={{ url: MEDIA, name: "huge.txt", format: "text" }}
      source="/media"
      openLink={() => false}
      fetcher={async () =>
        new Response("x", { headers: { "content-length": String(1e9) } })
      }
    />,
    { wrapper: ToastProvider },
  );
  expect(await screen.findByText(/open up to 20 MB/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
