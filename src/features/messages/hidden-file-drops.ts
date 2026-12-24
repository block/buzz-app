import { invoke, isTauri } from "@tauri-apps/api/core";
import { showHostToast } from "../../shared/design-system/ui/Toast";

const owners = new WeakMap<Element, object>();
/** Marks who takes the drops on `zone`, which can outlive them: a pane stays
 * while its composer changes with the conversation. Returns how to stop. */
export function ownDrops(zone: Element): () => void {
  const owner = {};
  owners.set(zone, owner);
  return () => {
    if (owners.get(zone) === owner) owners.delete(zone);
  };
}
function ownerOf(target: EventTarget) {
  let node = target instanceof Element ? target : null;
  while (node && !owners.has(node)) node = node.parentElement;
  return node && owners.get(node);
}

/** Since 2.50.3 WebKitGTK shows a page a drag of files as a link list with no
 * content, and no "Files". A dragged link lists plain text as well. */
const hidesFiles = (event: DragEvent) => {
  const types = event.dataTransfer?.types;
  return (
    !!types?.includes("text/uri-list") &&
    !types.includes("text/plain") &&
    !types.includes("Files")
  );
};

/** What a drag of `files` looks like where the engine shows them. */
function transferOf(files: readonly File[]) {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  // A script's own transfer ignores what a handler sets here.
  Object.defineProperty(transfer, "dropEffect", {
    value: "copy",
    writable: true,
  });
  return transfer;
}

function send(
  type: string,
  target: EventTarget,
  from: DragEvent,
  files: readonly File[],
) {
  const event = new DragEvent(type, {
    bubbles: true,
    cancelable: type !== "dragleave",
    composed: true,
    clientX: from.clientX,
    clientY: from.clientY,
    screenX: from.screenX,
    screenY: from.screenY,
    ctrlKey: from.ctrlKey,
    shiftKey: from.shiftKey,
    altKey: from.altKey,
    metaKey: from.metaKey,
    relatedTarget: from.relatedTarget,
    dataTransfer: transferOf(files),
  });
  target.dispatchEvent(event);
  return event;
}

/** How long the pick may take once the native side has offered the files. */
const PICK_MS = 5000;
let drops = 0;
/** The files just dropped, as the engine's own: the native side picks them in
 * a file input, as a file dialog would. So they have their real size and type,
 * and nothing is read before someone reads them. */
function droppedFiles() {
  const id = ++drops;
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = `application/x-buzz-dropped-files.${id}`;
  let pick = (_: Event) => {};
  let late: ReturnType<typeof setTimeout> | undefined;
  return new Promise<File[]>((resolve, reject) => {
    pick = (event) => {
      if ((event as CustomEvent<number>).detail === id) input.click();
    };
    window.addEventListener("buzz:dropped-files", pick);
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => reject(new Error("The files were not picked"));
    // A slow drive may take its time before this answers, but not after.
    invoke<boolean>("offer_dropped_files", { id }).then((offered) => {
      if (!offered) resolve([]);
      else
        late = setTimeout(
          () => reject(new Error("The file input did not answer")),
          PICK_MS,
        );
    }, reject);
  }).finally(() => {
    clearTimeout(late);
    window.removeEventListener("buzz:dropped-files", pick);
  });
}

/** On Linux, turns a drag whose files the engine hides into the file drag it
 * is, so every drop area works as it does elsewhere. The native side knows the
 * files and gives them out once, after the drop, which takes a moment. If the
 * drop area belongs to something else by then, nobody gets them. Returns how
 * to stop. */
export function revealHiddenFileDrops(): () => void {
  if (!isTauri() || !navigator.platform.startsWith("Linux")) return () => {};
  // A picture dragged out of the app itself lists the same types.
  let own = false;
  const begin = () => {
    own = true;
  };
  const end = () => {
    own = false;
  };
  // Pages see that a drag has files before they can read any.
  const unread = [new File([], "file")];
  const handle = (event: DragEvent) => {
    const { target, type } = event;
    if (own || !target || !hidesFiles(event)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (type === "drop") {
      void drop(event, target);
      return;
    }
    const shown = send(type, target, event, unread);
    if (type !== "dragleave" && event.dataTransfer)
      event.dataTransfer.dropEffect = shown.defaultPrevented
        ? (shown.dataTransfer?.dropEffect ?? "none")
        : "none";
  };
  const drop = async (event: DragEvent, target: EventTarget) => {
    const owner = ownerOf(target);
    const path = event.composedPath();
    const there = (node: EventTarget) =>
      !(node instanceof Node) || node.isConnected;
    let problem = "";
    try {
      const files = await droppedFiles();
      if (files.length && there(target) && ownerOf(target) === owner) {
        send("drop", target, event, files);
        return;
      }
      if (files.length)
        problem =
          "This view changed before the files arrived. Drop them again.";
    } catch (error) {
      console.error("Could not take the dropped files", error);
      problem = "Couldn’t take the dropped files. Drop them again.";
    }
    // The drag ends here, which takes the "drop here" marks away. What is left
    // of the drop area hears it, also when the part under the pointer is gone.
    send("dragleave", path.find(there) ?? window, event, unread);
    window.dispatchEvent(new Event("dragend"));
    if (problem) showHostToast(problem, "error");
  };
  const kinds = ["dragenter", "dragover", "dragleave", "drop"] as const;
  for (const kind of kinds) window.addEventListener(kind, handle, true);
  window.addEventListener("dragstart", begin, true);
  window.addEventListener("dragend", end, true);
  return () => {
    window.removeEventListener("dragstart", begin, true);
    window.removeEventListener("dragend", end, true);
    for (const kind of kinds) window.removeEventListener(kind, handle, true);
  };
}
