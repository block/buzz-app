// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import { UPLOAD_MAX_BYTES, UploadError } from "../relay/attachments";
import type { RelaySession } from "../relay/session";
import { attachmentDraft } from "./attachment-draft";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
import { revealHiddenFileDrops } from "./hidden-file-drops";
import { useFileDrop } from "./use-file-drop";

// jsdom has neither; these keep what the code under test uses.
class Transfer {
  files: File[] = [];
  dropEffect = "none";
  constructor(
    private readonly listed?: string[],
    private readonly links = "",
  ) {}
  getData = () => this.links;
  items = Object.assign([] as DataTransferItem[], {
    add: (file: File) => this.files.push(file),
  });
  get types() {
    return this.listed ?? (this.files.length ? ["Files"] : []);
  }
}
class Drag extends MouseEvent {
  readonly dataTransfer: Transfer;
  constructor(type: string, init: MouseEventInit & { dataTransfer: Transfer }) {
    super(type, init);
    this.dataTransfer = init.dataTransfer;
  }
}

/** The desktop host and engine: each drop's files, once `ready`, are picked in
 * the input the page made for that drop. */
let dropped: { files: File[]; ready: Promise<unknown> }[] = [];
const offered = new Map<string, File[]>();

let stop = () => {};
beforeEach(() => {
  vi.stubGlobal("DataTransfer", Transfer);
  vi.stubGlobal("DragEvent", Drag);
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  invoke.mockImplementation(async (_: string, { id }: { id: number }) => {
    const drop = dropped.shift();
    if (!drop) throw new Error("No files were just dropped");
    await drop.ready;
    if (!drop.files.length) return false;
    offered.set(String(id), drop.files);
    window.dispatchEvent(new CustomEvent("buzz:dropped-files", { detail: id }));
    return true;
  });
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
    this: HTMLInputElement,
  ) {
    const files = offered.get(this.accept.split(".").pop() ?? "");
    if (files) Object.defineProperty(this, "files", { value: files });
    this.dispatchEvent(new Event(files ? "change" : "cancel"));
  });
  stop = revealHiddenFileDrops();
});
afterEach(() => {
  vi.useRealTimers();
  stop();
  cleanup();
  dropped = [];
  offered.clear();
  invoke.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What the engine sends, with only the types it lists. */
function engine(
  zone: Element,
  type: string,
  types = ["text/uri-list", "text/html"],
  links = "",
) {
  const event = new Drag(type, {
    bubbles: true,
    cancelable: true,
    clientX: 7,
    dataTransfer: new Transfer(types, links),
  });
  act(() => void zone.dispatchEvent(event));
  return event;
}
/** Drags `files` over `zone` and lets go. Returns how to let them arrive. */
function drop(zone: Element, ...files: File[]) {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  dropped.push({ files, ready: promise });
  engine(zone, "dragenter");
  engine(zone, "dragover");
  expect(engine(zone, "drop").defaultPrevented).toBe(true);
  return () =>
    act(async () => {
      resolve();
      await new Promise((done) => setTimeout(done));
    });
}
/** A file of `size` that fails the test's count if anything reads it. */
function sized(name: string, size: number, read: () => unknown = vi.fn()) {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: size });
  for (const way of ["arrayBuffer", "slice", "stream", "text"] as const)
    Object.defineProperty(file, way, { value: read });
  return file;
}

type Attach = (to: string, files: readonly File[]) => void;
function Composer({ to, attach }: { to: string; attach: Attach }) {
  const form = useRef<HTMLFormElement>(null);
  const dragging = useFileDrop(form, true, (files) => attach(to, files));
  return <form ref={form}>{dragging ? "Drop files here" : to}</form>;
}
/** The pane and its header stay while the composer changes. */
function Pane({ to, attach }: { to: string | undefined; attach: Attach }) {
  return (
    <ToastProvider>
      <div data-attachment-drop-zone="">
        <header>Header</header>
        {to && <Composer key={to} to={to} attach={attach} />}
      </div>
    </ToastProvider>
  );
}

it("gives a drop area the engine's own files, unread", async () => {
  const attach = vi.fn<Attach>();
  render(<Pane to="alpha" attach={attach} />);
  const header = screen.getByText("Header");
  expect(engine(header, "dragover").dataTransfer.dropEffect).toBe("copy");
  expect(invoke).not.toHaveBeenCalled();
  const read = vi.fn();
  const files = [
    new File(["1"], "photo.heic", { type: "image/heif" }),
    sized("film.mp4", 400 * 2 ** 20, read),
  ];
  await drop(header, ...files)();
  const [to, got] = attach.mock.calls[0] ?? [];
  expect(to).toBe("alpha");
  expect(got?.[0]).toBe(files[0]);
  expect(got?.[1]).toBe(files[1]);
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByText("Drop files here")).toBeNull();
});

it.each([
  ["another conversation", "beta"],
  ["no conversation", undefined],
])(
  "gives the files to nobody when the pane shows %s by then",
  async (_, to) => {
    const attach = vi.fn<Attach>();
    const { rerender } = render(<Pane to="alpha" attach={attach} />);
    const arrive = drop(screen.getByText("Header"), new File(["1"], "a.txt"));
    rerender(<Pane to={to} attach={attach} />);
    await arrive();
    expect(attach).not.toHaveBeenCalled();
    expect(screen.queryByText("Drop files here")).toBeNull();
    expect(
      await screen.findByText(/view changed before the files arrived/),
    ).toBeTruthy();
  },
);

it("ends the drag where the part under the pointer went away", async () => {
  const attach = vi.fn<Attach>();
  const row = document.createElement("p");
  render(<Pane to="alpha" attach={attach} />);
  screen.getByText("Header").append(row);
  const arrive = drop(row, new File(["1"], "a.txt"));
  engine(row, "dragover");
  expect(screen.getByText("Drop files here")).toBeTruthy();
  row.remove();
  await arrive();
  expect(attach).not.toHaveBeenCalled();
  expect(screen.queryByText("Drop files here")).toBeNull();
});

it("gives up on a pick that the engine never answers", async () => {
  const attach = vi.fn<Attach>();
  vi.mocked(HTMLInputElement.prototype.click).mockImplementation(() => {});
  render(<Pane to="alpha" attach={attach} />);
  const arrive = drop(screen.getByText("Header"), new File(["1"], "a.txt"));
  // The drive itself may be slower than the pick is allowed to be.
  vi.useFakeTimers();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.queryByText(/Drop them again/)).toBeNull();
  const arrived = arrive();
  await act(() => vi.advanceTimersByTimeAsync(5_100));
  await arrived;
  vi.useRealTimers();
  expect(await screen.findByText(/Drop them again/)).toBeTruthy();
  expect(attach).not.toHaveBeenCalled();
  expect(screen.queryByText("Drop files here")).toBeNull();
});

it("keeps two drops in a row apart", async () => {
  const attach = vi.fn<Attach>();
  const [first, second] = ["alpha", "beta"].map((to) =>
    render(<Pane to={to} attach={attach} />),
  );
  if (!first || !second) throw new Error("unreachable");
  const [one, two] = [new File(["1"], "1.txt"), new File(["2"], "2.txt")];
  const header = (pane: typeof first) =>
    within(pane.container).getByText("Header");
  const slow = drop(header(first), one);
  const fast = drop(header(second), two);
  await fast();
  await slow();
  expect(attach.mock.calls).toEqual([
    ["beta", [two]],
    ["alpha", [one]],
  ]);
});

it("ends the drag without a word when only a folder was dropped", async () => {
  const attach = vi.fn<Attach>();
  render(<Pane to="alpha" attach={attach} />);
  const arrive = drop(screen.getByText("Header"));
  engine(screen.getByText("Header"), "dragover");
  await arrive();
  expect(attach).not.toHaveBeenCalled();
  expect(screen.queryByText("Drop files here")).toBeNull();
  expect(screen.queryByText(/Drop them again/)).toBeNull();
});

it("leaves limits and failed reads to the composer, file by file", async () => {
  const upload = vi.fn(async (file: File) => {
    if (file.name === "film0.mp4") return new Promise<never>(() => {});
    await file.slice(0, 1).arrayBuffer();
    return { url: `https://relay.test/${file.name}`, name: file.name };
  });
  const store = attachmentDraft(
    {
      attachments: { prepare: async (file: File) => file, upload },
    } as unknown as RelaySession,
    "key",
    "channel",
  );
  let refused: readonly string[] = [];
  render(
    <Pane to="alpha" attach={(_, files) => (refused = store.add(files))} />,
  );
  const ignored = vi.fn();
  const broken = sized("broken.mp4", 400 * 2 ** 20, () => {
    throw new Error("The file could not be read.");
  });
  await drop(
    screen.getByText("Header"),
    sized("huge.mp4", UPLOAD_MAX_BYTES + 1, ignored),
    broken,
    new File(["fine"], "fine.txt"),
    // One more of these fits, and waits: nothing reads it before its turn.
    ...Array.from({ length: 10 }, (_, n) =>
      sized(`film${n}.mp4`, 400 * 2 ** 20, ignored),
    ),
  )();
  await waitFor(() =>
    expect(store.snapshot().map((item) => [item.file.name, item.status]))
      // The others pass a file's or the draft's limit.
      .toEqual([
        ["broken.mp4", "error"],
        ["fine.txt", "ready"],
        ["film0.mp4", "uploading"],
      ]),
  );
  expect(refused).toEqual([
    `huge.mp4: ${new UploadError("size").message}`,
    expect.stringMatching(
      /^film1.mp4, .* and 6 more: Attachment drafts are full/,
    ),
  ]);
  expect(ignored).not.toHaveBeenCalled();
});

it("leaves the drop of a link without text to the page", async () => {
  const attach = vi.fn<Attach>();
  render(<Pane to="alpha" attach={attach} />);
  const header = screen.getByText("Header");
  const seen = vi.fn();
  header.addEventListener("drop", seen);
  const types = ["text/uri-list"];
  const link = "https://example.org/page\r\n";
  // It looks like files until it is dropped.
  engine(header, "dragover", types);
  expect(screen.getByText("Drop files here")).toBeTruthy();
  const event = engine(header, "drop", types, link);
  expect(seen).toHaveBeenCalledExactlyOnceWith(event);
  expect(event.defaultPrevented).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByText("Drop files here")).toBeNull();

  // A file listed after a link is still a file.
  const file = new File(["1"], "a.txt");
  dropped.push({ files: [file], ready: Promise.resolve() });
  engine(header, "drop", types, `${link}file:///a.txt\r\n`);
  await waitFor(() => expect(attach).toHaveBeenCalledWith("alpha", [file]));
});

it("shows no drop where nothing takes files", () => {
  render(<p>Nothing</p>);
  const over = engine(screen.getByText("Nothing"), "dragover");
  expect(over.dataTransfer.dropEffect).toBe("none");
  expect(over.defaultPrevented).toBe(true);
});

it("lets a text field have a link, and no file", async () => {
  render(<input aria-label="Search" />);
  const field = screen.getByLabelText("Search");
  // Were this one claimed as "none", the engine would send no drop at all.
  expect(engine(field, "dragover").defaultPrevented).toBe(false);
  const link = engine(field, "drop", undefined, "https://example.org/page");
  expect(link.defaultPrevented).toBe(false);
  await drop(field, new File(["1"], "a.txt"))();
});

it("leaves dragged links and visible files alone", () => {
  render(<p>Zone</p>);
  const zone = screen.getByText("Zone");
  const over = vi.fn();
  zone.addEventListener("dragover", over);
  for (const types of [["text/uri-list", "text/plain"], ["Files"]]) {
    const event = engine(zone, "dragover", types);
    expect(over).toHaveBeenLastCalledWith(event);
  }
  // A picture of the app's own, until its drag ends.
  zone.dispatchEvent(new Event("dragstart", { bubbles: true }));
  const event = engine(zone, "dragover");
  expect(over).toHaveBeenLastCalledWith(event);
  zone.dispatchEvent(new Event("dragend", { bubbles: true }));
  expect(engine(zone, "dragover")).not.toBe(over.mock.lastCall?.[0]);
});

/** Whether a drag over `zone` is shown to the page as one of files. */
const reveals = (zone: Element) => {
  const seen = vi.fn();
  zone.addEventListener("dragover", seen);
  const event = engine(zone, "dragover");
  zone.removeEventListener("dragover", seen);
  return seen.mock.lastCall?.[0] !== event;
};
const start = () =>
  new Event("dragstart", { bubbles: true, cancelable: true, composed: true });

it.each(["", "stopPropagation", "stopImmediatePropagation"] as const)(
  "takes files after the page canceled a drag of its own (%s)",
  (stopped) => {
    render(<p>Zone</p>);
    const zone = screen.getByText("Zone");
    zone.addEventListener("dragstart", (event) => {
      event.preventDefault();
      if (stopped) event[stopped]();
    });
    zone.dispatchEvent(start());
    expect(reveals(zone)).toBe(true);
  },
);

it("takes files after a drag whose source left the page", () => {
  render(<p>Zone</p>);
  const zone = screen.getByText("Zone");
  const row = document.createElement("div");
  const picture = document.createElement("img");
  row.append(picture);
  document.body.append(row);
  picture.dispatchEvent(start());
  row.remove();
  expect(reveals(zone)).toBe(false);
  picture.dispatchEvent(new Event("dragend", { bubbles: true }));
  expect(reveals(zone)).toBe(true);
});

it.each(["pointerdown", "pointerup", "mousedown", "mouseup"])(
  "takes files after a drag that never began, from the next %s",
  (type) => {
    render(<p>Zone</p>);
    const zone = screen.getByText("Zone");
    zone.dispatchEvent(start());
    expect(reveals(zone)).toBe(false);
    zone.dispatchEvent(new Event(type, { bubbles: true }));
    expect(reveals(zone)).toBe(true);
  },
);

it("knows the page's own drag while files dropped before it arrive", async () => {
  render(<Pane to="alpha" attach={vi.fn()} />);
  const header = screen.getByText("Header");
  // A folder: the page tells its drop area that the drag ended.
  const arrive = drop(header);
  header.dispatchEvent(start());
  await arrive();
  expect(reveals(header)).toBe(false);
});
