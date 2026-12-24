// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
import { revealHiddenFileDrops } from "./hidden-file-drops";

// jsdom has neither; these keep what the code under test uses.
class Transfer {
  files: File[] = [];
  dropEffect = "none";
  constructor(private readonly listed?: string[]) {}
  items = { add: (file: File) => this.files.push(file) };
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

let stop = () => {};
let zone: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("DataTransfer", Transfer);
  vi.stubGlobal("DragEvent", Drag);
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  zone = document.body.appendChild(document.createElement("div"));
  stop = revealHiddenFileDrops();
});
afterEach(() => {
  stop();
  zone.remove();
  invoke.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What the engine sends, with only the types it lists. */
function engine(type: string, types = ["text/uri-list", "text/html"]) {
  const event = new Drag(type, {
    bubbles: true,
    cancelable: true,
    clientX: 7,
    dataTransfer: new Transfer(types),
  });
  zone.dispatchEvent(event);
  return event;
}

it("shows a drop area the files the engine hides", async () => {
  invoke.mockImplementation((command: string) =>
    Promise.resolve(
      command === "dropped_files"
        ? [{ index: 0, name: "tin.png", size: 3 }]
        : new Uint8Array([1, 2, 3]).buffer,
    ),
  );
  zone.addEventListener("dragover", (event) => event.preventDefault());
  const over = engine("dragover");
  expect(over.defaultPrevented).toBe(true);
  expect(over.dataTransfer.dropEffect).toBe("copy");
  expect(invoke).not.toHaveBeenCalled();

  const dropped = new Promise<DragEvent>((resolve) =>
    zone.addEventListener("drop", resolve),
  );
  expect(engine("drop").defaultPrevented).toBe(true);
  const { dataTransfer, clientX } = await dropped;
  expect(clientX).toBe(7);
  const [file] = Array.from(dataTransfer?.files ?? []);
  expect([file?.name, file?.type, file?.size]).toEqual([
    "tin.png",
    "image/png",
    3,
  ]);
});

it("shows no drop where nothing takes files", () => {
  expect(engine("dragover").dataTransfer.dropEffect).toBe("none");
});

it("ends the drag when there is nothing to give", async () => {
  invoke.mockResolvedValue([]);
  const drop = vi.fn();
  zone.addEventListener("drop", drop);
  const left = new Promise<DragEvent>((resolve) =>
    zone.addEventListener("dragleave", resolve),
  );
  engine("drop");
  // Drop areas only follow a drag that has files.
  expect((await left).dataTransfer?.types).toEqual(["Files"]);
  expect(drop).not.toHaveBeenCalled();
});

it("names a file too large to read by its real size", async () => {
  invoke.mockResolvedValue([{ index: 0, name: "film.mov", size: 2 ** 40 }]);
  const dropped = new Promise<DragEvent>((resolve) =>
    zone.addEventListener("drop", resolve),
  );
  engine("drop");
  expect((await dropped).dataTransfer?.files[0]?.size).toBe(2 ** 40);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("leaves dragged links and visible files alone", () => {
  const over = vi.fn();
  zone.addEventListener("dragover", over);
  for (const types of [["text/uri-list", "text/plain"], ["Files"]]) {
    const event = engine("dragover", types);
    expect(over).toHaveBeenLastCalledWith(event);
  }
  // A picture of the app's own, until its drag ends.
  zone.dispatchEvent(new Event("dragstart", { bubbles: true }));
  const event = engine("dragover");
  expect(over).toHaveBeenLastCalledWith(event);
  zone.dispatchEvent(new Event("dragend", { bubbles: true }));
  expect(engine("dragover")).not.toBe(over.mock.lastCall?.[0]);
});
