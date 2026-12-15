// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { stubAvatarBrowserApis } from "../../features/agents/avatar-testing";
stubAvatarBrowserApis();
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { type ComponentProps, createRef, lazy, useState } from "react";
import type {
  Agent,
  AgentAvatarSource,
  Agents,
  RegisteredAgentAvatarSource,
} from "../../features/agents/service";
import {
  prepareAvatarStill,
  readAnimatedAvatarImage,
  uploadAnimatedAvatar,
  uploadAvatar,
} from "../../features/profiles/avatar-upload";
import { AgentIdentityDialog } from "./AgentIdentityDialog";
import {
  AgentAvatarPicker,
  type AvatarPrepare,
  type AvatarSelection,
  PICK_WAIT_MS,
} from "./AgentAvatarPicker";

vi.mock("../../features/profiles/avatar-upload", async (actual) => ({
  ...(await actual<typeof import("../../features/profiles/avatar-upload")>()),
  readAnimatedAvatarImage: vi.fn(),
  prepareAvatarStill: vi.fn(),
  uploadAvatar: vi.fn(),
  uploadAnimatedAvatar: vi.fn(),
}));

HTMLImageElement.prototype.decode = () => Promise.resolve();
afterEach(() => {
  cleanup();
  vi.mocked(uploadAvatar).mockReset();
  vi.mocked(uploadAnimatedAvatar).mockReset();
  vi.mocked(readAnimatedAvatarImage).mockReset();
  vi.mocked(prepareAvatarStill).mockReset();
});

const picture = "https://images.example/current.png";
const png = (bytes = "png") => new Blob([bytes], { type: "image/png" });
/** A WebP too large to save as a still pick, holding `label` after its header. */
const bigWebp = (label = "") =>
  new Blob(["RIFF\0\0\0\0WEBP", label, new Uint8Array(4 * 1024 * 1024)], {
    type: "image/webp",
  });
type Choose = ComponentProps<AgentAvatarSource["component"]>["choose"];
type Draw = (seed: string) => Promise<Blob | string>;
/** A render the test settles. */
function later() {
  let resolve: (image: Blob | string) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<Blob | string>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
/** Until the test ends, removing the focused element first blurs it while it
 * is still in the page, with no element taking focus, as Chromium does. */
function blurOnRemoval() {
  const remove = Node.prototype.removeChild;
  const spy = vi
    .spyOn(Node.prototype, "removeChild")
    .mockImplementation(function <T extends Node>(this: Node, child: T): T {
      const focused = document.activeElement;
      if (focused && focused !== document.body && child.contains(focused)) {
        focused.dispatchEvent(new FocusEvent("blur", { relatedTarget: null }));
        focused.dispatchEvent(
          new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
        );
      }
      return remove.call(this, child) as T;
    });
  onTestFinished(() => spy.mockRestore());
}
/** The preview shows the picture drawn from these bytes. */
const showing = (bytes: string) =>
  document.querySelector(`img[src="data:image/png;base64,${btoa(bytes)}"]`);

/** One source whose picture for a seed is `draw(seed)`: by default a PNG
 * holding the seed's own text. */
function faces() {
  let choose: Choose = () => {};
  let draw: Draw = async (seed) => png(seed);
  const image = vi.fn((seed: string) => draw(seed));
  const names: string[] = [];
  const source: RegisteredAgentAvatarSource = Object.freeze({
    id: "faces",
    key: "buzz.faces/faces",
    pluginId: "buzz.faces",
    revision: "bundled",
    title: "Faces",
    icon: <svg />,
    image,
    component: (props) => {
      choose = props.choose;
      names.push(props.name);
      return (
        <>
          <button
            type="button"
            disabled={props.disabled}
            onClick={() => props.choose("red")}
          >
            Red face {props.seed ?? ""}
          </button>
          <button
            type="button"
            disabled={props.disabled}
            onClick={() => props.choose("blue")}
          >
            Blue face
          </button>
          {/* One element for both, as React reuses it: Animate is disabled
              until there is something to animate. */}
          <button
            type="button"
            disabled={props.disabled || !props.seed}
            onClick={() => props.choose(null)}
          >
            {props.seed ? "Back to picks" : "Animate"}
          </button>
          <input aria-label="Face note" disabled={props.disabled} />
        </>
      );
    },
  });
  return {
    source,
    image,
    names,
    setDraw: (next: Draw) => {
      draw = next;
    },
    choose: (seed: unknown) => act(() => choose(seed as string)),
  };
}

function setup() {
  const made = faces();
  let sources: readonly RegisteredAgentAvatarSource[] = [made.source];
  const listeners = new Set<() => void>();
  const setSources = (next: readonly RegisteredAgentAvatarSource[]) =>
    act(() => {
      sources = next;
      for (const listener of listeners) listener();
    });
  /** The registry changes; its listeners hear of it later. */
  const unannounced = (next: readonly RegisteredAgentAvatarSource[]) => {
    sources = next;
  };
  const agents = {
    save: vi.fn(async () => {}),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    avatarSources: () => sources,
    memberships: () => [],
  } as unknown as Agents & { save: ReturnType<typeof vi.fn> };
  const onClose = vi.fn();
  render(
    <AgentIdentityDialog
      agent={
        {
          key: "a".repeat(64),
          pubkey: "a".repeat(64),
          name: "  Ada\u3000 Lovelace ",
          picture,
          relay: "https://a.example",
          place: "here",
        } as Agent
      }
      agents={agents}
      onClose={onClose}
      finalFocus={createRef()}
    />,
  );
  return {
    ...made,
    agents,
    onClose,
    setSources,
    unannounced,
    user: userEvent.setup(),
    save: () => screen.getByRole("button", { name: "Save changes" }),
  };
}

it("shows a source as a tab and saves its pick as an ordinary uploaded image", async () => {
  const { agents, onClose, user, save, names, image } = setup();
  vi.mocked(uploadAvatar).mockResolvedValueOnce("https://images.example/face");
  expect(save()).toBeDisabled();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  // The host normalizes the name the source sees.
  expect(names.at(-1)).toBe("Ada Lovelace");
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  // The seed is the pick at once; its picture follows.
  expect(
    screen.getByRole("button", { name: "Red face red" }),
  ).toBeInTheDocument();
  await waitFor(() => expect(showing("red")).not.toBeNull());
  await user.click(save());
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/face",
    }),
  );
  const [file, community] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(file?.type).toBe("image/png");
  expect(await file?.text()).toBe("red");
  expect(community).toBe("https://a.example");
  // One render, shared by the preview and Save.
  expect(image).toHaveBeenCalledExactlyOnceWith("red");
  expect(onClose).toHaveBeenCalledOnce();
});

it.each(["Blob", "data URL"])(
  "saves a source's animation from a %s with its still, as the Upload tab does",
  async (form) => {
    const { agents, user, save, setDraw } = setup();
    const chunk = (kind: string, length: number) => [
      ...[0, 0, 0, length],
      ...new TextEncoder().encode(kind),
      ...new Array<number>(length + 4).fill(0),
    ];
    const still = Uint8Array.from([
      ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      ...chunk("IHDR", 13),
      ...chunk("IDAT", 8),
      ...chunk("IEND", 0),
    ]);
    // Too large for a still pick: only the still shown has to fit.
    const moving = new Uint8Array(400 * 1024);
    moving.set(new TextEncoder().encode("RIFF\0\0\0\0WEBP"));
    vi.mocked(readAnimatedAvatarImage).mockResolvedValue({
      poster: new File([still], "avatar", { type: "image/png" }),
      animation: new File([moving], "avatar", { type: "image/webp" }),
    });
    setDraw(async () =>
      form === "Blob"
        ? new Blob([moving], { type: "image/webp" })
        : `data:image/webp;base64,${Buffer.from(moving).toString("base64")}`,
    );
    const saved =
      "https://images.example/still.png#buzz-anim=https%3A%2F%2Fimages.example%2Fmoving.webp";
    vi.mocked(uploadAnimatedAvatar).mockResolvedValueOnce(saved);
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    await user.click(screen.getByRole("button", { name: /Red face/ }));
    const shown = `data:image/png;base64,${btoa(String.fromCharCode(...still))}`;
    await waitFor(() =>
      expect(document.querySelector(`img[src="${shown}"]`)).not.toBeNull(),
    );
    await user.click(save());
    await waitFor(() =>
      expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
        picture: saved,
      }),
    );
    const [parts, community] =
      vi.mocked(uploadAnimatedAvatar).mock.calls[0] ?? [];
    const bytes = async (file?: File) =>
      new Uint8Array((await file?.arrayBuffer()) ?? new ArrayBuffer(0));
    expect(await bytes(parts?.poster)).toEqual(still);
    expect(await bytes(parts?.animation)).toEqual(moving);
    expect(community).toBe("https://a.example");
    expect(uploadAvatar).not.toHaveBeenCalled();
  },
);

it.each(["strip", "fill"] as const)(
  "offers a source's over-cap animation as its still, saved only once chosen (%s)",
  async (layout) => {
    const { agents, user, save, setDraw, source, setSources } = setup();
    if (layout === "fill")
      setSources([Object.freeze({ ...source, layout: "fill" as const })]);
    vi.mocked(readAnimatedAvatarImage).mockImplementation(async (file) =>
      file.size > 1024 ? "still-only" : undefined,
    );
    const failing = later();
    const making = later();
    vi.mocked(prepareAvatarStill)
      .mockReturnValueOnce(failing.promise as Promise<File>)
      .mockReturnValue(making.promise as Promise<File>);
    vi.mocked(uploadAvatar).mockResolvedValueOnce(
      "https://images.example/still",
    );
    setDraw(async (seed) => (seed === "blue" ? png("blue") : bigWebp()));
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    // A first pick that fits shows, so it can't pass for the still.
    await user.click(screen.getByRole("button", { name: "Blue face" }));
    await waitFor(() => expect(showing("blue")).not.toBeNull());
    await user.click(screen.getByRole("button", { name: /Red face/ }));
    expect(await screen.findByText(/Too large to animate/)).toBeInTheDocument();
    // Until the offer is answered there is nothing Save could send, and
    // nothing is being prepared yet.
    expect(save()).toBeDisabled();
    expect(screen.queryByText("Preparing still picture…")).toBeNull();
    // A still that can't be made leaves nothing to show or save, and says so.
    await user.click(screen.getByRole("button", { name: "Use still picture" }));
    failing.reject(new Error("decode"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/didn't open/);
    expect(screen.queryByText("Preparing still picture…")).toBeNull();
    expect(screen.queryByText("Still picture")).toBeNull();
    expect(save()).toBeDisabled();
    // The source no longer shows the pick as chosen, and focus is on its tab.
    expect(
      screen.getByRole("button", { name: "Red face" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Faces" })).toHaveFocus();
    // Picking it again offers the still again.
    await user.click(screen.getByRole("button", { name: /Red face/ }));
    const tabFocus = vi.fn();
    screen
      .getByRole("tab", { name: "Faces" })
      .addEventListener("focus", tabFocus);
    await user.click(
      await screen.findByRole("button", { name: "Use still picture" }),
    );
    // While the still is made, nothing passes for it and Save stays off.
    expect(screen.getByText("Preparing still picture…")).toBeInTheDocument();
    expect(showing("blue")).toBeNull();
    expect(screen.queryByText("Still picture")).toBeNull();
    expect(save()).toBeDisabled();
    // The offer's button went; focus stays on a control in both layouts.
    expect(
      layout === "fill"
        ? screen.getByRole("button", { name: "Choose another" })
        : screen.getByRole("tab", { name: "Faces" }),
    ).toHaveFocus();
    // On a fill tab focus goes straight there, never by way of the tab.
    if (layout === "fill") expect(tabFocus).not.toHaveBeenCalled();
    making.resolve(new File(["still"], "avatar.png", { type: "image/png" }));
    await waitFor(() => expect(showing("still")).not.toBeNull());
    expect(screen.queryByText("Preparing still picture…")).toBeNull();
    if (layout === "fill") {
      // A fill tab shows the still in place of the designs, which would
      // promise the animation, and keeps focus on a control.
      expect(showing("still")).toBeVisible();
      expect(screen.getByText("Still picture")).toBeVisible();
      expect(screen.queryByRole("button", { name: /Red face/ })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Choose another" }),
      ).toHaveFocus();
    }
    // Taking the still saves nothing yet.
    expect(uploadAvatar).not.toHaveBeenCalled();
    expect(screen.queryByText(/Too large to animate/)).toBeNull();
    await user.click(save());
    await waitFor(() =>
      expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
        picture: "https://images.example/still",
      }),
    );
    const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
    expect(await file?.text()).toBe("still");
    expect(uploadAnimatedAvatar).not.toHaveBeenCalled();
  },
);

it.each(["cleared", "replaced", "removed with the avatar"] as const)(
  "stops making a still when its pick is %s",
  async (how) => {
    const { user, setDraw, choose } = setup();
    vi.mocked(readAnimatedAvatarImage).mockImplementation(async (file) =>
      file.size > 1024 ? "still-only" : undefined,
    );
    let signal: AbortSignal | undefined;
    vi.mocked(prepareAvatarStill).mockImplementation((_, given) => {
      signal = given;
      return new Promise<File>(() => {});
    });
    setDraw(async (seed) => (seed === "blue" ? png("blue") : bigWebp()));
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    await user.click(screen.getByRole("button", { name: /Red face/ }));
    await user.click(
      await screen.findByRole("button", { name: "Use still picture" }),
    );
    expect(signal?.aborted).toBe(false);
    if (how === "cleared") choose(null);
    else if (how === "replaced")
      await user.click(screen.getByRole("button", { name: "Blue face" }));
    else {
      await user.click(screen.getByRole("button", { name: "Remove avatar" }));
      // Nothing of it comes back on its tab either.
      await user.click(screen.getByRole("tab", { name: "Faces" }));
    }
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText("Preparing still picture…")).toBeNull();
  },
);

it("leaves the avatar unchanged on a source's tab until it picks", async () => {
  const { user, save } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  // Nothing picked yet: Save stays off and Remove avatar stays for the
  // agent's own picture.
  expect(save()).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Remove avatar" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  expect(save()).toBeEnabled();
});

it("removes the avatar at once while a pick is still drawing", async () => {
  const { user, save, agents, setDraw, image } = setup();
  const stuck = later();
  setDraw(() => stuck.promise);
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  await user.click(screen.getByRole("button", { name: "Remove avatar" }));
  const started = Date.now();
  await user.click(save());
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: null,
    }),
  );
  // Save never waited on the abandoned pick.
  expect(Date.now() - started).toBeLessThan(PICK_WAIT_MS / 2);
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(image).toHaveBeenCalledOnce();
});

it("keeps a pick through its source's removal, so Save retries the same bytes", async () => {
  const { agents, user, save, setSources } = setup();
  vi.mocked(uploadAvatar)
    .mockRejectedValueOnce(new Error("Upload failed"))
    .mockResolvedValueOnce("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  await user.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
  setSources([]);
  // The tab, its icon and controls go; the failed Save's pick stays.
  expect(
    screen.queryByRole("button", { name: /Red face/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Faces" })).not.toBeInTheDocument();
  expect(screen.getByText(/source is off/)).toBeInTheDocument();
  await user.click(save());
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/face",
    }),
  );
  const [first] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  const [second] = vi.mocked(uploadAvatar).mock.calls[1] ?? [];
  expect(await second?.text()).toBe(await first?.text());
});

it("shows a failed upload's alert beside a source's still offer, until a newer offer retires it", async () => {
  const { user, save, setDraw } = setup();
  setDraw(async () => bigWebp());
  vi.mocked(readAnimatedAvatarImage)
    .mockResolvedValueOnce("still-only")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce("still-only");
  vi.mocked(prepareAvatarStill).mockResolvedValue(
    new File(["still"], "avatar.png", { type: "image/png" }),
  );
  const sending = later();
  vi.mocked(uploadAvatar)
    .mockRejectedValueOnce(new Error("Upload failed"))
    .mockReturnValueOnce(sending.promise as Promise<string>);
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  expect(await screen.findByText(/Too large to animate/)).toBeInTheDocument();
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["image"], "image.png", { type: "image/png" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
  expect(
    screen.getByRole("button", { name: "Use still picture" }),
  ).toBeInTheDocument();
  // An upload's own offer is newer: only it shows, and taking it shows none.
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["big"], "big.webp", { type: "image/webp" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Use still from upload" }),
    ).toBeEnabled(),
  );
  expect(screen.getAllByRole("button", { name: /^Use still/ })).toHaveLength(1);
  await user.click(
    screen.getByRole("button", { name: "Use still from upload" }),
  );
  expect(
    await screen.findByRole("button", { name: "Cancel upload" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
  // The old pick's offer doesn't come back when that upload fails: the
  // retired pick is gone, so Save stays off and the source shows no pick.
  sending.reject(new Error("Upload failed again"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Upload failed again",
  );
  expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
  expect(save()).toBeDisabled();
  expect(screen.getByRole("button", { name: "Red face" })).toBeInTheDocument();
  // Picking it again offers its still again.
  vi.mocked(readAnimatedAvatarImage).mockResolvedValueOnce("still-only");
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  expect(
    await screen.findByRole("button", { name: "Use still picture" }),
  ).toBeEnabled();
  expect(save()).toBeDisabled();
});

it("retires a slow pick's offer that lands under a newer upload's offer", async () => {
  const { user, save, setDraw } = setup();
  const drawing = later();
  setDraw(() => drawing.promise as Promise<Blob>);
  vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["big"], "big.webp", { type: "image/webp" }),
  );
  expect(
    await screen.findByRole("button", { name: "Use still from upload" }),
  ).toBeEnabled();
  // The pick lands after the upload's offer shows: it is older, so it goes.
  drawing.resolve(bigWebp());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Red face" }),
    ).toBeInTheDocument(),
  );
  expect(screen.getAllByRole("button", { name: /^Use still/ })).toHaveLength(1);
  expect(save()).toBeDisabled();
});

it("retires a slow pick's offer that lands after a newer upload's offer and a tab round trip", async () => {
  const { user, setDraw } = setup();
  const drawing = later();
  setDraw(() => drawing.promise as Promise<Blob>);
  vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await user.click(screen.getByRole("tab", { name: "Gloopies" }));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["big"], "big.webp", { type: "image/webp" }),
  );
  expect(
    await screen.findByRole("button", { name: "Use still from upload" }),
  ).toBeEnabled();
  // Leaving the tab drops the upload's offer, but the pick is still older.
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  const back = screen.getByRole("button", { name: "Back to picks" });
  act(() => back.focus());
  drawing.resolve(bigWebp());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Red face" }),
    ).toBeInTheDocument(),
  );
  expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
  // The focused control turned disabled with the pick, so focus moves to the
  // source's tab.
  expect(back).toBeDisabled();
  expect(document.activeElement).toBe(
    screen.getByRole("tab", { name: "Faces" }),
  );
});

it("leaves focus where the user moved it when a retired pick disables the control they left", async () => {
  const { user, setDraw } = setup();
  const drawing = later();
  setDraw(() => drawing.promise as Promise<Blob>);
  vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await user.click(screen.getByRole("tab", { name: "Gloopies" }));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["big"], "big.webp", { type: "image/webp" }),
  );
  expect(
    await screen.findByRole("button", { name: "Use still from upload" }),
  ).toBeEnabled();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  const back = screen.getByRole("button", { name: "Back to picks" });
  act(() => back.focus());
  // The user moves focus off to the page, as a click on plain text does.
  act(() => back.blur());
  drawing.resolve(bigWebp());
  await waitFor(() => expect(back).toBeDisabled());
  expect(document.activeElement).toBe(document.body);
});

it.each(["the page", "the dialog"] as const)(
  "returns focus to the tab when a click on the focused control disables it after WebKit moved focus to %s",
  async (to) => {
    const { user } = setup();
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    await user.click(screen.getByRole("button", { name: /Red face/ }));
    const back = screen.getByRole("button", { name: "Back to picks" });
    act(() => back.focus());
    // WebKit, on mouse-down, moves focus off a button before its click.
    fireEvent.pointerDown(back);
    act(() =>
      to === "the page" ? back.blur() : screen.getByRole("dialog").focus(),
    );
    expect(back).not.toHaveFocus();
    fireEvent.click(back);
    expect(back).toBeDisabled();
    expect(screen.getByRole("tab", { name: "Faces" })).toHaveFocus();
  },
);

it("draws a pick again when it is chosen again while a render older than an upload's offer runs", async () => {
  const { user, setDraw } = setup();
  const draws = [later(), later()];
  let drawn = 0;
  setDraw(() => (draws[drawn++] ?? later()).promise as Promise<Blob>);
  vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await user.click(screen.getByRole("tab", { name: "Gloopies" }));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["big"], "big.webp", { type: "image/webp" }),
  );
  expect(
    await screen.findByRole("button", { name: "Use still from upload" }),
  ).toBeEnabled();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  // The running render would be retired, so choosing it again draws anew,
  // and that newer render's offer shows.
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  draws[0]?.resolve(bigWebp());
  draws[1]?.resolve(bigWebp());
  expect(
    await screen.findByRole("button", { name: "Use still picture" }),
  ).toBeEnabled();
});

it("retires a pick's offer that lands with a newer upload's, before React shows either", async () => {
  const { user, save, setDraw } = setup();
  setDraw(async () => bigWebp());
  type Read = Awaited<ReturnType<typeof readAnimatedAvatarImage>>;
  const reads: ((parts: Read) => void)[] = [];
  vi.mocked(readAnimatedAvatarImage).mockImplementation(
    () => new Promise<Read>((resolve) => reads.push(resolve)),
  );
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(reads).toHaveLength(1));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["big"], "big.webp", { type: "image/webp" }),
  );
  await waitFor(() => expect(reads).toHaveLength(2));
  // The upload's read ends first, the older pick's right after, and both
  // settle before React renders again.
  await act(async () => {
    reads[1]?.("still-only");
    reads[0]?.("still-only");
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(
    await screen.findByRole("button", { name: "Use still from upload" }),
  ).toBeEnabled();
  expect(screen.getAllByRole("button", { name: /^Use still/ })).toHaveLength(1);
  expect(save()).toBeDisabled();
});

it.each(["over the cap", "under the cap"] as const)(
  "lands a pick drawing %s after the upload's still is taken and cancelled only if it fits",
  async (size) => {
    const { user, save, setDraw } = setup();
    const drawing = later();
    setDraw(() => drawing.promise as Promise<Blob>);
    vi.mocked(readAnimatedAvatarImage)
      .mockResolvedValueOnce("still-only")
      .mockResolvedValueOnce(
        size === "over the cap" ? "still-only" : undefined,
      );
    // The still's upload waits, so it can be cancelled.
    vi.mocked(prepareAvatarStill).mockReturnValue(new Promise<File>(() => {}));
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    await user.click(screen.getByRole("button", { name: /Red face/ }));
    await user.upload(
      screen.getByLabelText("Upload an image"),
      new File(["big"], "big.webp", { type: "image/webp" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Use still from upload" }),
    );
    await user.click(screen.getByRole("button", { name: "Cancel upload" }));
    drawing.resolve(size === "over the cap" ? bigWebp() : png("red"));
    if (size === "under the cap") {
      // A good pick is still the newest choice: it lands and saves.
      await waitFor(() => expect(showing("red")).not.toBeNull());
      expect(save()).toBeEnabled();
      return;
    }
    // Its offer is older than the upload's still, which was taken: it goes,
    // and nothing of the pick comes back.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Red face" }),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
    expect(screen.queryByText(/Too large to animate/)).toBeNull();
    expect(save()).toBeDisabled();
  },
);

it.each([
  "its still is taken and cancelled",
  "its offer shows",
  "it lands",
] as const)(
  "keeps an off-tab pick's offer from coming back once a newer upload's %s",
  async (step) => {
    const { user, save, setDraw } = setup();
    setDraw(async () => bigWebp());
    vi.mocked(readAnimatedAvatarImage)
      .mockResolvedValueOnce("still-only")
      .mockResolvedValueOnce(step === "it lands" ? undefined : "still-only");
    vi.mocked(prepareAvatarStill).mockReturnValue(new Promise<File>(() => {}));
    vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/up.png");
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    await user.click(screen.getByRole("button", { name: /Red face/ }));
    expect(
      await screen.findByRole("button", { name: "Use still picture" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("tab", { name: "Gloopies" }));
    await user.upload(
      screen.getByLabelText("Upload an image"),
      new File(["image"], step === "it lands" ? "image.png" : "big.webp", {
        type: step === "it lands" ? "image/png" : "image/webp",
      }),
    );
    if (step === "it lands") {
      // Cancel goes once the upload is done.
      await waitFor(() => expect(uploadAvatar).toHaveBeenCalledOnce());
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Cancel upload" }),
        ).toBeNull(),
      );
      expect(save()).toBeEnabled();
    } else {
      const offer = await screen.findByRole("button", {
        name: "Use still from upload",
      });
      if (step === "its still is taken and cancelled") {
        await user.click(offer);
        await user.click(screen.getByRole("button", { name: "Cancel upload" }));
      }
    }
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    expect(
      screen.getByRole("button", { name: "Red face" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
  },
);

it("keeps a landed upload when an older pick lands over the cap before React shows it", async () => {
  const { Harness, prepare, setDraw, changes } = pickerHarness();
  render(<Harness community="https://a.example" />);
  const user = userEvent.setup();
  setDraw(async () => bigWebp());
  type Read = Awaited<ReturnType<typeof readAnimatedAvatarImage>>;
  const reads: ((parts: Read) => void)[] = [];
  vi.mocked(readAnimatedAvatarImage).mockImplementation(
    () => new Promise<Read>((resolve) => reads.push(resolve)),
  );
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/up.png");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(reads).toHaveLength(1));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["image"], "image.png", { type: "image/png" }),
  );
  await waitFor(() => expect(reads).toHaveLength(2));
  // The upload lands first, the older pick's offer right after, both before
  // React renders again.
  await act(async () => {
    reads[1]?.(undefined);
    await vi.waitFor(() =>
      expect(changes).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "image",
          picture: "https://images.example/up.png",
        }),
      ),
    );
    reads[0]?.("still-only");
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
  expect(screen.queryByText(/Too large to animate/)).toBeNull();
  expect(await act(() => prepare("https://a.example"))).toBe(
    "https://images.example/up.png",
  );
  // Back on the source's tab, its offer is gone too.
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
});

it.each(["pick, then upload", "upload, then pick"] as const)(
  "offers only the newest over-cap still: %s",
  async (order) => {
    const { agents, user, save, setDraw } = setup();
    setDraw(async () => bigWebp("pick"));
    vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
    // Each still and its upload name the image they came from.
    vi.mocked(prepareAvatarStill).mockImplementation(
      async (file) =>
        new File(
          [`${(await file.slice(0, 16).text()).match(/pick|file/)?.[0]}-still`],
          "avatar.png",
          { type: "image/png" },
        ),
    );
    vi.mocked(uploadAvatar).mockImplementation(
      async (file) => `https://images.example/${await file.text()}`,
    );
    const blobs = new Map<string, Blob>();
    const objectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((blob) => {
        const url = `blob:image-${blobs.size}`;
        blobs.set(url, blob as Blob);
        return url;
      });
    onTestFinished(() => objectUrl.mockRestore());
    /** What every image on screen shows. */
    const previews = () =>
      Promise.all(
        [...document.querySelectorAll("img")].map(({ src }) =>
          src.startsWith("data:image/png;base64,")
            ? atob(src.slice(22))
            : blobs.get(src)?.text(),
        ),
      );
    const offer = () => screen.getByRole("button", { name: /^Use still/ });
    const pick = async () => {
      await user.click(screen.getByRole("button", { name: /Red face/ }));
      await screen.findByRole("button", { name: "Use still picture" });
    };
    const upload = async () => {
      await user.upload(
        screen.getByLabelText("Upload an image"),
        new File(["file"], "big.webp", { type: "image/webp" }),
      );
      // The offer is off while the upload reads its file.
      await waitFor(() => expect(offer()).toBeEnabled());
    };
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    if (order === "pick, then upload") {
      await pick();
      await upload();
    } else {
      await upload();
      await pick();
    }
    const newest = order === "pick, then upload" ? "file" : "pick";
    await user.click(offer());
    expect(screen.queryByRole("button", { name: /^Use still/ })).toBeNull();
    await waitFor(async () =>
      expect(await previews()).toContain(`${newest}-still`),
    );
    await user.click(save());
    await waitFor(() =>
      expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
        picture: `https://images.example/${newest}-still`,
      }),
    );
  },
);

it("restores the saved avatar, Save off, when a source goes before a pick", async () => {
  const { user, save, setSources } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  screen.getByRole("button", { name: /Red face/ }).focus();
  setSources([]);
  await waitFor(() =>
    expect(
      screen.queryByRole("tab", { name: "Faces" }),
    ).not.toBeInTheDocument(),
  );
  expect(save()).toBeDisabled();
  const selected = screen.getByRole("tab", { name: "Upload image" });
  expect(selected).toHaveAttribute("aria-selected", "true");
  // Focus inside the vanished tab returns to the selected tab.
  expect(selected).toHaveFocus();
});

it("clears a failed pick's alert when its source goes", async () => {
  const { user, setSources, setDraw } = setup();
  setDraw(async () => {
    throw new Error("Couldn't draw this face.");
  });
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't draw this face.",
  );
  setSources([]);
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
  );
});

it("keeps a failed upload's alert when a source's render lands after it", async () => {
  const { user, setDraw } = setup();
  const held = later();
  setDraw(() => held.promise);
  vi.mocked(uploadAvatar).mockRejectedValueOnce(new Error("Upload failed"));
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  // A photo uploads while the face still renders, and fails.
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["image"], "image.png", { type: "image/png" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
  await act(async () => held.resolve(png("red")));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  expect(screen.getByRole("alert")).toHaveTextContent("Upload failed");
});

it("keeps an upload's progress and Cancel in view on a fill source's tab", async () => {
  const { source, setSources, user } = setup();
  setSources([Object.freeze({ ...source, layout: "fill" as const })]);
  let signal: AbortSignal | undefined;
  vi.mocked(uploadAvatar).mockImplementationOnce((_file, _community, next) => {
    signal = next;
    return new Promise(() => {});
  });
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["image"], "image.png", { type: "image/png" }),
  );
  expect(
    await screen.findByRole("progressbar", { name: "Uploading image" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel upload" }));
  expect(signal?.aborted).toBe(true);
});

it("shows a failed pick's alert only while that pick is selected", async () => {
  const { user, setDraw } = setup();
  setDraw(async () => {
    throw new Error("Couldn't draw this face.");
  });
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't draw this face.",
  );
  await user.click(screen.getByRole("tab", { name: "Gloopies" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // Back on its tab, the failed pick is selected again and says why.
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't draw this face.",
  );
  // Remove avatar replaces the draft from outside the picker.
  await user.click(screen.getByRole("button", { name: "Remove avatar" }));
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
  );
});

it("uploads nothing when the registry drops the source before the picker hears of it", async () => {
  const { user, save, agents, setSources, unannounced } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  fireEvent.click(save());
  // While Save reads the landed render, the registry lets go of its source;
  // React hears of it only after Save settles.
  unannounced([]);
  await waitFor(() =>
    expect(
      screen.queryByRole("alert") ?? vi.mocked(uploadAvatar).mock.calls[0],
    ).toBeTruthy(),
  );
  setSources([]);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This avatar's source is off. Choose another avatar.",
  );
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(agents.save).not.toHaveBeenCalled();
});

it("takes a pick back with null: Save keeps the avatar beneath", async () => {
  const { user, save, agents, choose } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  expect(save()).toBeEnabled();
  choose(null);
  await waitFor(() => expect(save()).toBeDisabled());
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.click(save());
  expect(agents.save).not.toHaveBeenCalled();
});

it("ignores an invalid, late or locked pick", async () => {
  const { user, save, setSources, choose, source, setDraw, image } = setup();
  setDraw(async () => new Blob(["text"], { type: "text/plain" }));
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  choose("text");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Choose a PNG, JPEG, GIF or WebP image under 380 KiB.",
  );
  choose("x".repeat(257));
  expect(await screen.findByRole("alert")).toHaveTextContent(/invalid seed/);
  choose("");
  choose(7);
  expect(image).toHaveBeenCalledExactlyOnceWith("text");
  setSources([]);
  await waitFor(() => expect(save()).toBeDisabled());
  choose("red");
  // A re-enabled source is a fresh registration; the old one stays fenced.
  setSources([{ ...source }]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(save()).toBeDisabled();
  expect(image).toHaveBeenCalledOnce();
});

/** Each alert on screen: "invalid" for the invalid-seed one, else its text.
 * The picker and the dialog may both show the same failure. */
const alerts = () => [
  ...new Set(
    screen
      .queryAllByRole("alert")
      .map((alert) =>
        /invalid seed/.test(alert.textContent ?? "")
          ? "invalid"
          : (alert.textContent ?? ""),
      ),
  ),
];

it("makes an invalid seed the pick: an older render landing later never clears it or saves", async () => {
  const { user, save, agents, setDraw, choose } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  const red = later();
  setDraw(() => red.promise);
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  choose("");
  await waitFor(() => expect(alerts()).toEqual(["invalid"]));
  await act(async () => red.resolve(png("red")));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(alerts()).toEqual(["invalid"]);
  expect(showing("red")).toBeNull();
  await user.click(save());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(alerts()).toEqual(["invalid"]);
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(agents.save).not.toHaveBeenCalled();
  // A valid pick after it saves normally.
  setDraw(async (seed) => png(seed));
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  await waitFor(() => expect(showing("blue")).not.toBeNull());
  await user.click(save());
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/face",
    }),
  );
  expect(uploadAvatar).toHaveBeenCalledOnce();
  expect(await vi.mocked(uploadAvatar).mock.calls[0]?.[0].text()).toBe("blue");
});

it("retires a failed Save's kept file when a newer seed is invalid, then saves the next valid pick", async () => {
  const { user, save, agents, choose } = setup();
  vi.mocked(uploadAvatar)
    .mockRejectedValueOnce(new Error("Upload failed"))
    .mockResolvedValueOnce("https://images.example/blue");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  await user.click(save());
  await waitFor(() => expect(alerts()).toContain("Upload failed"));
  choose("");
  await waitFor(() => expect(alerts()).toEqual(["invalid"]));
  // Save refuses with the validation error; the kept red file never retries.
  await user.click(save());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(alerts()).toEqual(["invalid"]);
  expect(uploadAvatar).toHaveBeenCalledOnce();
  expect(agents.save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  await waitFor(() => expect(showing("blue")).not.toBeNull());
  await user.click(save());
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/blue",
    }),
  );
  expect(uploadAvatar).toHaveBeenCalledTimes(2);
  expect(await vi.mocked(uploadAvatar).mock.calls[1]?.[0].text()).toBe("blue");
});

it("restores the previous choice and moves focus when a picked source goes before Save", async () => {
  const { user, save, setSources } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  screen.getByRole("tab", { name: "Faces" }).focus();
  blurOnRemoval();
  setSources([]);
  await waitFor(() => expect(save()).toBeDisabled());
  expect(screen.queryByRole("tab", { name: "Faces" })).not.toBeInTheDocument();
  expect(screen.queryByText(/source is off/)).not.toBeInTheDocument();
  const selected = screen.getByRole("tab", { name: "Upload image" });
  expect(selected).toHaveAttribute("aria-selected", "true");
  // The focused tab itself went away; focus returns to the selected tab.
  expect(selected).toHaveFocus();
});

it("moves focus to the selected tab when a source goes while its still offer has focus", async () => {
  const { user, setDraw, setSources } = setup();
  setDraw(async () => bigWebp());
  vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  const offer = await screen.findByRole("button", {
    name: "Use still picture",
  });
  act(() => offer.focus());
  blurOnRemoval();
  setSources([]);
  expect(
    screen.queryByRole("button", { name: "Use still picture" }),
  ).toBeNull();
  expect(screen.getByRole("tab", { name: "Upload image" })).toHaveFocus();
});

it("moves focus to the selected tab when a failed upload removes Cancel upload", async () => {
  const { user, setSources } = setup();
  const sending = later();
  vi.mocked(uploadAvatar).mockReturnValueOnce(
    sending.promise as Promise<string>,
  );
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["image"], "image.png", { type: "image/png" }),
  );
  const cancel = await screen.findByRole("button", { name: "Cancel upload" });
  // A control the upload doesn't own goes to the selected tab, not Cancel.
  act(() => screen.getByRole("tab", { name: "Faces" }).focus());
  blurOnRemoval();
  setSources([]);
  expect(screen.getByRole("tab", { name: "Upload image" })).toHaveFocus();
  act(() => cancel.focus());
  sending.reject(new Error("Upload failed"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
  expect(cancel).not.toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Upload image" })).toHaveFocus();
});

it.each([
  "presses plain text outside the card",
  "focuses a field outside the card",
  "holds the right button on Cancel upload and focuses a field outside the card",
] as const)(
  "leaves focus where the user moved it after Use still from upload when the user %s and the upload fails",
  async (move) => {
    const { user } = setup();
    vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
    vi.mocked(prepareAvatarStill).mockResolvedValue(
      new File(["still"], "avatar.png", { type: "image/png" }),
    );
    const sending = later();
    vi.mocked(uploadAvatar).mockReturnValueOnce(
      sending.promise as Promise<string>,
    );
    await user.upload(
      screen.getByLabelText("Upload an image"),
      new File(["big"], "big.webp", { type: "image/webp" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Use still from upload" }),
    );
    expect(
      await screen.findByRole("button", { name: "Cancel upload" }),
    ).toHaveFocus();
    if (move === "presses plain text outside the card")
      await user.click(screen.getByText("Change avatar"));
    else {
      const field = document.body.appendChild(document.createElement("input"));
      onTestFinished(() => field.remove());
      if (move === "focuses a field outside the card") await user.click(field);
      else {
        // A left click while the right button is held fires no pointerdown.
        fireEvent.pointerDown(
          screen.getByRole("button", { name: "Cancel upload" }),
          {
            button: 2,
          },
        );
        act(() => field.focus());
      }
    }
    const moved = document.activeElement;
    sending.reject(new Error("Upload failed"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
    expect(document.activeElement).toBe(moved);
  },
);

it("leaves focus where a press outside the card left it when a source goes after removing its own control", async () => {
  const { user, source, setSources } = setup();
  const Once = () => {
    const [shown, setShown] = useState(true);
    return shown ? (
      <button type="button" onClick={() => setShown(false)}>
        Once
      </button>
    ) : null;
  };
  setSources([Object.freeze({ ...source, component: Once })]);
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  // The source removes its focused control in its own render, which the
  // card never hears of; the browser drops focus to the page.
  await user.click(screen.getByRole("button", { name: "Once" }));
  expect(document.activeElement).toBe(document.body);
  // Plain text outside the card that keeps focus and stops the press.
  const title = screen.getByText("Change avatar");
  title.addEventListener("pointerdown", (event) => event.stopPropagation());
  title.addEventListener("mousedown", (event) => event.preventDefault());
  await user.click(title);
  expect(document.activeElement).toBe(document.body);
  setSources([]);
  expect(document.activeElement).toBe(document.body);
});

it.each(["outside", "inside"] as const)(
  "returns focus to a tab when a source goes after a focus handler %s the card moved focus into it",
  async (where) => {
    const { user, setSources } = setup();
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    const blue = screen.getByRole("button", { name: "Blue face" });
    // As a dialog's focus guard does, an element hands its focus to a control
    // in the card while its own focus event still runs. Inside, the guard is
    // a tab that stays when the source goes.
    let guard = screen.getByRole("tab", { name: "Gloopies" });
    if (where === "outside") {
      const outside = document.createElement("button");
      guard = document.body.appendChild(outside);
      onTestFinished(() => outside.remove());
    }
    guard.addEventListener("focusin", () => blue.focus());
    act(() => guard.focus());
    expect(blue).toHaveFocus();
    blurOnRemoval();
    setSources([]);
    expect(screen.getByRole("tab", { name: "Upload image" })).toHaveFocus();
  },
);

it("sends focus to a fill tab's own tab, not Choose another, after a still taken as its source went", async () => {
  const { user, source, setDraw, setSources } = setup();
  const fill = Object.freeze({ ...source, layout: "fill" as const });
  const other = Object.freeze({
    ...fill,
    id: "others",
    key: "buzz.faces/others",
    title: "Others",
  });
  setSources([fill, other]);
  vi.mocked(readAnimatedAvatarImage).mockImplementation(async (file) =>
    file.size > 1024 ? "still-only" : undefined,
  );
  vi.mocked(prepareAvatarStill).mockResolvedValue(
    new File(["still"], "avatar.png", { type: "image/png" }),
  );
  setDraw(async () => bigWebp());
  // Faces keeps a still.
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await user.click(
    await screen.findByRole("button", { name: "Use still picture" }),
  );
  await waitFor(() => expect(showing("still")).not.toBeNull());
  // Others' still is taken in the same commit that removes Others.
  await user.click(screen.getByRole("tab", { name: "Others" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  const offer = await screen.findByRole("button", {
    name: "Use still picture",
  });
  act(() => {
    offer.click();
    setSources([fill]);
  });
  expect(screen.queryByRole("tab", { name: "Others" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  expect(screen.getByRole("button", { name: "Choose another" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Faces" })).toHaveFocus();
});

it("shows and saves only the newest pick, whatever order renders finish in", async () => {
  const { user, save, agents, setDraw } = setup();
  vi.mocked(uploadAvatar).mockResolvedValueOnce("https://images.example/face");
  const renders = new Map<string, ReturnType<typeof later>>();
  setDraw((seed) => {
    const pending = later();
    renders.set(seed, pending);
    return pending.promise;
  });
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  await act(async () => renders.get("blue")?.resolve(png("blue")));
  await waitFor(() => expect(showing("blue")).not.toBeNull());
  await act(async () => renders.get("red")?.resolve(png("red")));
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The slower, older render never replaces the preview.
  expect(showing("red")).toBeNull();
  expect(showing("blue")).not.toBeNull();
  await user.click(save());
  await waitFor(() => expect(agents.save).toHaveBeenCalled());
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("blue");
});

it("lets Save wait for the newest pick's render and upload what it shows", async () => {
  const { user, save, agents, setDraw, image } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  // Blue is picked, and Save starts before its render has landed.
  const blue = later();
  setDraw(() => blue.promise);
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  // Enter in the source's field saves; the wait disables that field, so
  // focus goes to the source's tab rather than the page. The field is
  // pressed again while it has focus first.
  await user.click(screen.getByLabelText("Face note"));
  await user.type(screen.getByLabelText("Face note"), "{Enter}");
  expect(save()).toBeDisabled();
  expect(screen.getByRole("tab", { name: "Faces" })).toHaveFocus();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(uploadAvatar).not.toHaveBeenCalled();
  await act(async () => blue.resolve(png("blue")));
  await waitFor(() => expect(agents.save).toHaveBeenCalled());
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("blue");
  expect(showing("blue")).not.toBeNull();
  // Save shared the preview's render rather than drawing again.
  expect(image.mock.calls).toEqual([["red"], ["blue"]]);
});

it("drops a replaced pick's failure and waits for the newest", async () => {
  const { user, save, agents, choose, setDraw } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  const old = later();
  const green = later();
  setDraw((seed) => (seed === "old" ? old.promise : green.promise));
  choose("old");
  choose("green");
  await user.click(save());
  await act(async () => old.reject(new Error("old pick failed")));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(uploadAvatar).not.toHaveBeenCalled();
  // A replaced pick's failure says nothing and doesn't stop Save.
  expect(screen.queryByText("old pick failed")).not.toBeInTheDocument();
  await act(async () => green.resolve(png("green")));
  await waitFor(() => expect(agents.save).toHaveBeenCalled());
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("green");
});

it("refuses Save when the newest pick fails, then saves the next pick", async () => {
  const { user, save, agents, choose, setDraw } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  const broken = later();
  setDraw(async (seed) => (seed === "broken" ? broken.promise : png(seed)));
  choose("broken");
  await user.click(save());
  await act(async () => broken.reject(new Error("Couldn't draw this face.")));
  // Save's refusal says why, once.
  await waitFor(() =>
    expect(screen.getAllByText("Couldn't draw this face.")).toHaveLength(1),
  );
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(agents.save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  await user.click(save());
  await waitFor(() => expect(agents.save).toHaveBeenCalled());
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("blue");
});

it("drops a failed Save's alert when its source goes and the avatar before returns", async () => {
  const { user, save, agents, choose, setDraw, setSources } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  const broken = later();
  setDraw(async (seed) => (seed === "broken" ? broken.promise : png(seed)));
  choose("broken");
  await user.click(save());
  await act(async () => broken.reject(new Error("Couldn't draw this face.")));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't draw this face.",
    ),
  );
  setSources([]);
  await waitFor(() => expect(save()).toBeDisabled());
  // The face is gone with its source; its failure no longer applies.
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(agents.save).not.toHaveBeenCalled();
});

it("refuses every Save after the newest pick fails, rather than saving the face from before", async () => {
  const { user, save, agents, choose, setDraw } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  setDraw(async (seed) => {
    if (seed === "broken") throw new Error("Couldn't draw this face.");
    return png(seed);
  });
  choose("broken");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't draw this face.",
  );
  // The failure is already showing when Save is pressed, twice.
  for (let attempt = 0; attempt < 2; attempt++) {
    await user.click(save());
    await waitFor(() => expect(save()).toBeEnabled());
    expect(
      screen.getAllByText("Couldn't draw this face.").length,
    ).toBeGreaterThan(0);
  }
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(agents.save).not.toHaveBeenCalled();
  // Another tab's avatar is what the preview shows, so it saves; back on
  // the source, its failure still stands.
  await user.click(screen.getByRole("tab", { name: "Gloopies" }));
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(save());
  await waitFor(() => expect(save()).toBeEnabled());
  expect(uploadAvatar).not.toHaveBeenCalled();
  // A pick that lands clears it.
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  await waitFor(() => expect(showing("blue")).not.toBeNull());
  await user.click(save());
  await waitFor(() => expect(agents.save).toHaveBeenCalled());
  const files = vi.mocked(uploadAvatar).mock.calls.map(([file]) => file);
  expect(files).toHaveLength(1);
  expect(await files[0]?.text()).toBe("blue");
});

it.each([
  ["an Error with no message", () => new Error()],
  ["an Error with only spaces", () => new Error("   ")],
  ["no reason", () => undefined],
  ["an empty string", () => ""],
  ["a synchronous throw", "sync"],
])("refuses Save when the newest render fails with %s", async (_, reason) => {
  const { user, save, agents, choose, setDraw } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  setDraw(
    reason === "sync"
      ? () => {
          throw new Error();
        }
      : () => Promise.reject((reason as () => unknown)()),
  );
  choose("blank");
  const pickError = "Choose a PNG, JPEG, GIF or WebP image under 380 KiB.";
  expect(await screen.findByRole("alert")).toHaveTextContent(pickError);
  await user.click(save());
  await waitFor(() => expect(save()).toBeEnabled());
  expect(screen.getAllByText(pickError).length).toBeGreaterThan(0);
  // Red is still shown, but it isn't the pick last made, so nothing saves.
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(agents.save).not.toHaveBeenCalled();
});

it("saves another tab's avatar after a source's pick fails", async () => {
  const { user, save, agents, choose, setDraw } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  setDraw(() => Promise.reject(new Error("Couldn't draw this face.")));
  choose("broken");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn't draw this face.",
  );
  await user.click(screen.getByRole("tab", { name: "Gloopies" }));
  await user.click(save());
  await waitFor(() => expect(agents.save).toHaveBeenCalledOnce());
  // The Gloopie shown is saved; the failed source's bytes never upload.
  expect(uploadAvatar).not.toHaveBeenCalled();
  const [, change] = agents.save.mock.calls[0] ?? [];
  expect(change.picture).not.toMatch(/^data:|images\.example\/face/);
});

it("keeps a pick still drawing when the file dialog is canceled", async () => {
  const { user, save, agents, setDraw } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  const blue = later();
  setDraw(() => blue.promise);
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: "Blue face" }));
  // Upload image opens the file dialog; nothing is chosen there.
  await user.click(screen.getByRole("tab", { name: "Upload image" }));
  await act(async () => blue.resolve(png("blue")));
  await waitFor(() => expect(showing("blue")).not.toBeNull());
  await user.click(save());
  await waitFor(() => expect(agents.save).toHaveBeenCalled());
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("blue");
});

it("ends Save's wait at once when the source goes, without asking to choose there", async () => {
  const { user, save, agents, choose, setSources, setDraw } = setup();
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  setDraw(() => new Promise<Blob>(() => {}));
  choose("stuck");
  await user.click(save());
  const started = Date.now();
  setSources([]);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This avatar's source is off. Choose another avatar.",
  );
  expect(Date.now() - started).toBeLessThan(PICK_WAIT_MS / 2);
  expect(screen.queryByText(/Choose it again/)).not.toBeInTheDocument();
  expect(uploadAvatar).not.toHaveBeenCalled();
  expect(agents.save).not.toHaveBeenCalled();
});

it("rejects a pick the avatar previews could not show", async () => {
  const { user, choose, setDraw } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  setDraw(
    async () => new Blob([new Uint8Array(381 * 1024)], { type: "image/png" }),
  );
  choose("big");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This picture is over 380 KiB. Choose a smaller one.",
  );
  setDraw(async () => `data:image/png;base64,${"A".repeat(512 * 1024)}`);
  choose("long");
  expect(await screen.findByRole("alert")).toHaveTextContent("over 380 KiB");
});

it("refuses an oversized data URL by its length, before reading it", async () => {
  const { user, choose, setDraw } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  setDraw(async () => `data:image/gif;base64,${"A".repeat(14 * 1024 * 1024)}`);
  choose("huge");
  expect(await screen.findByRole("alert")).toHaveTextContent("over 380 KiB");
  expect(readAnimatedAvatarImage).not.toHaveBeenCalled();
});

it.each(["Blob", "data URL"])(
  "refuses an over-cap PNG as a %s by its size, before reading it",
  async (form) => {
    const { user, choose, setDraw } = setup();
    const big = new Uint8Array(400 * 1024);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await user.click(screen.getByRole("tab", { name: "Faces" }));
    setDraw(async () =>
      form === "Blob"
        ? new Blob([big], { type: "image/png" })
        : `data:image/png;base64,${Buffer.from(big).toString("base64")}`,
    );
    choose("big");
    expect(await screen.findByRole("alert")).toHaveTextContent("over 380 KiB");
    expect(readAnimatedAvatarImage).not.toHaveBeenCalled();
    expect(prepareAvatarStill).not.toHaveBeenCalled();
  },
);

it.each([
  [
    "malformed base64",
    `data:image/gif;base64,R0lG*ODlh${"A".repeat(4 * 1024)}`,
  ],
  [
    "a type its bytes don't match",
    `data:image/gif;base64,${btoa("not an image")}`,
  ],
])("refuses a data URL with %s before decoding it all", async (_, url) => {
  const { user, choose, setDraw } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  setDraw(async () => url);
  choose("bad");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Choose a PNG, JPEG, GIF or WebP image under 380 KiB.",
  );
  expect(readAnimatedAvatarImage).not.toHaveBeenCalled();
});

it("holds a data URL declared as a GIF to the still cap when its bytes are a PNG", async () => {
  const { user, choose, setDraw } = setup();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  const png = new Uint8Array(400 * 1024);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  setDraw(
    async () => `data:image/gif;base64,${Buffer.from(png).toString("base64")}`,
  );
  choose("png");
  expect(await screen.findByRole("alert")).toHaveTextContent("over 380 KiB");
  expect(readAnimatedAvatarImage).not.toHaveBeenCalled();
});

it("picks an animated PNG's default frame, so it never plays", async () => {
  const { agents, user, save, setDraw } = setup();
  const chunk = (kind: string, payload: number[]) => [
    ...[0, 0, 0, payload.length],
    ...new TextEncoder().encode(kind),
    ...payload,
    ...[0, 0, 0, 0],
  ];
  const apng = Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
    ...chunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]),
    ...chunk("IEND", []),
  ]);
  setDraw(async () => new Blob([apng], { type: "image/png" }));
  vi.mocked(prepareAvatarStill).mockResolvedValue(
    new File(["still"], "avatar.png", { type: "image/png" }),
  );
  vi.mocked(uploadAvatar).mockResolvedValueOnce("https://images.example/still");
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("still")).not.toBeNull());
  await user.click(save());
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/still",
    }),
  );
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("still");
  expect(uploadAnimatedAvatar).not.toHaveBeenCalled();
});

it("starts a same-id replacement empty, even after a failed Save", async () => {
  const { user, save, setSources, source } = setup();
  vi.mocked(uploadAvatar).mockRejectedValueOnce(new Error("Upload failed"));
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  // An unsaved pick never passes to a new registration under the same id.
  setSources([{ ...source }]);
  await waitFor(() => expect(save()).toBeDisabled());
  expect(screen.getByRole("tab", { name: "Upload image" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  expect(screen.getByRole("button", { name: "Red face" })).toBeInTheDocument();
  // A failed Save's attempt stays, but never selects or seeds the replacement.
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  await user.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
  setSources([{ ...source }]);
  expect(screen.getByRole("tab", { name: "Faces" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  expect(screen.getByText(/source is off/)).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  expect(screen.getByRole("button", { name: "Red face" })).toBeInTheDocument();
});

it("keeps the attempt's preview when its source goes during the upload", async () => {
  const { user, save, setSources, agents } = setup();
  let land: (url: string) => void = () => {};
  vi.mocked(uploadAvatar).mockImplementationOnce(
    () => new Promise<string>((resolve) => (land = resolve)),
  );
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.click(screen.getByRole("button", { name: /Red face/ }));
  await waitFor(() => expect(showing("red")).not.toBeNull());
  await user.click(save());
  await waitFor(() => expect(uploadAvatar).toHaveBeenCalledOnce());
  setSources([]);
  // The tab goes at once; the preview stays what Save is writing.
  expect(screen.queryByRole("tab", { name: "Faces" })).not.toBeInTheDocument();
  expect(showing("red")).not.toBeNull();
  expect(document.querySelector(`img[src="${picture}"]`)).toBeNull();
  await act(async () => land("https://images.example/face"));
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/face",
    }),
  );
});

/** A picker with one source whose picks the test makes, and Save's handle. */
function pickerHarness(source = faces()) {
  const sources = [source.source];
  const avatarRef = createRef<AvatarPrepare>();
  /** Every selection the picker hands up, as it hands it. */
  const changes = vi.fn<(next: AvatarSelection) => void>();
  function Harness({
    community,
    open = true,
    shown = sources,
  }: {
    community: string;
    open?: boolean;
    shown?: typeof sources;
  }) {
    const [selection, setSelection] = useState<AvatarSelection>({
      kind: "image",
      picture,
    });
    return (
      <>
        <output>
          {selection.kind === "source" && selection.file ? "picked" : ""}
        </output>
        {open && (
          <AgentAvatarPicker
            name="Ada"
            selection={selection}
            disabled={false}
            community={community}
            sources={shown}
            onChange={(next) => {
              changes(next);
              setSelection(next);
            }}
            onBusyChange={() => {}}
            avatarRef={avatarRef}
          />
        )}
      </>
    );
  }
  const prepare = (destination: string) => {
    const ref = avatarRef.current;
    if (!ref) throw new Error("no picker");
    return ref.prepare(destination);
  };
  return { ...source, Harness, prepare, changes };
}

it("refuses Save, without hanging, when a render stalls, and recovers on a new pick", async () => {
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  const { Harness, prepare, choose, setDraw, image } = pickerHarness();
  render(<Harness community="https://a.example" />);
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  choose("red");
  expect(await screen.findByText("picked")).toBeInTheDocument();
  const stuck = later();
  setDraw(() => stuck.promise);
  vi.useFakeTimers();
  try {
    choose("blue");
    const saving = prepare("https://a.example");
    const refused = expect(saving).rejects.toThrow(
      "Faces didn't finish this avatar. Choose it again, then save.",
    );
    await act(() => vi.advanceTimersByTimeAsync(PICK_WAIT_MS));
    await refused;
  } finally {
    vi.useRealTimers();
  }
  expect(uploadAvatar).not.toHaveBeenCalled();
  // A second Save with no new choice refuses too; it never sends red.
  await expect(act(() => prepare("https://a.example"))).rejects.toThrow(
    "Faces didn't finish this avatar. Choose it again, then save.",
  );
  expect(uploadAvatar).not.toHaveBeenCalled();
  // Choosing the same seed again draws it again, and that render saves.
  setDraw(async (seed) => png(seed));
  choose("blue");
  await waitFor(async () =>
    expect(await act(() => prepare("https://a.example"))).toBe(
      "https://images.example/face",
    ),
  );
  expect(image.mock.calls).toEqual([["red"], ["blue"], ["blue"]]);
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("blue");
  // The stalled render landing late changes nothing now.
  await act(async () => stuck.resolve(png("stale")));
  expect(showing("stale")).toBeNull();
});

it("clears a stall once the stalled render lands, since it is still the pick", async () => {
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  const { Harness, prepare, choose, setDraw } = pickerHarness();
  render(<Harness community="https://a.example" />);
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  const slow = later();
  setDraw(() => slow.promise);
  vi.useFakeTimers();
  try {
    choose("blue");
    const refused = expect(prepare("https://a.example")).rejects.toThrow(
      /didn't finish/,
    );
    await act(() => vi.advanceTimersByTimeAsync(PICK_WAIT_MS));
    await refused;
  } finally {
    vi.useRealTimers();
  }
  await act(async () => slow.resolve(png("blue")));
  expect(await screen.findByText("picked")).toBeInTheDocument();
  await expect(act(() => prepare("https://a.example"))).resolves.toBe(
    "https://images.example/face",
  );
  const [file] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(await file?.text()).toBe("blue");
});

it("draws a seed once: choosing it again keeps its render", async () => {
  const { Harness, choose, image } = pickerHarness();
  render(<Harness community="https://a.example" />);
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  choose("red");
  choose("red");
  expect(await screen.findByText("picked")).toBeInTheDocument();
  choose("red");
  expect(image).toHaveBeenCalledExactlyOnceWith("red");
});

it("leaves the draft alone when a render lands after the picker closes", async () => {
  const { Harness, choose, setDraw } = pickerHarness();
  const red = later();
  setDraw(() => red.promise);
  const view = render(<Harness community="https://a.example" />);
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  choose("red");
  view.rerender(<Harness community="https://a.example" open={false} />);
  await act(async () => red.resolve(png("red")));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByText("picked")).toBeNull();
});

it("holds Use still from upload while no community is selected, then takes it once one is", async () => {
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/still");
  const { Harness } = pickerHarness();
  vi.mocked(readAnimatedAvatarImage).mockResolvedValue("still-only");
  const still = new File(["still"], "avatar.png", { type: "image/png" });
  vi.mocked(prepareAvatarStill).mockResolvedValue(still);
  const view = render(<Harness community="https://a.example" />);
  const user = userEvent.setup();
  // An upload from a source's tab, which has its own community hint.
  await user.click(screen.getByRole("tab", { name: "Faces" }));
  await user.upload(
    screen.getByLabelText("Upload an image"),
    new File(["big"], "big.webp", { type: "image/webp" }),
  );
  const offer = await screen.findByRole("button", {
    name: "Use still from upload",
  });
  act(() => offer.focus());
  // The community goes while the offer shows: its button turns off, says
  // why, and focus on it moves to the selected tab, not the page.
  view.rerender(<Harness community="" />);
  expect(offer).toBeDisabled();
  expect(offer).toHaveAccessibleDescription(
    "Select a community to use this still.",
  );
  expect(screen.getByRole("tab", { selected: true })).toHaveFocus();
  // The offer says why itself, so the card's general hint steps aside.
  expect(
    screen.getByText("Select a community to use this avatar."),
  ).not.toBeVisible();
  // A focused source tab that goes still returns focus to the selected tab.
  const faces = screen.getByRole("tab", { name: "Faces" });
  act(() => faces.focus());
  blurOnRemoval();
  view.rerender(<Harness community="" shown={[]} />);
  expect(faces).not.toBeInTheDocument();
  expect(screen.getByRole("tab", { selected: true })).toHaveFocus();
  // A community coming back turns the same offer on, and taking it uploads
  // the still there.
  view.rerender(<Harness community="https://b.example" />);
  expect(offer).toBeEnabled();
  expect(
    screen.queryByText("Select a community to use this still."),
  ).toBeNull();
  await user.click(offer);
  await waitFor(() => expect(uploadAvatar).toHaveBeenCalledOnce());
  const [file, community] = vi.mocked(uploadAvatar).mock.calls[0] ?? [];
  expect(file).toBe(still);
  expect(community).toBe("https://b.example");
});

it("uploads a failed Save's file again to the community of each new Save", async () => {
  vi.mocked(uploadAvatar)
    .mockRejectedValueOnce(new Error("Upload failed"))
    .mockResolvedValueOnce("https://images.example/b-face");
  const { Harness, prepare, choose, image } = pickerHarness();
  const view = render(<Harness community="https://a.example" />);
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  choose("red");
  expect(await screen.findByText("picked")).toBeInTheDocument();
  await expect(act(() => prepare("https://a.example"))).rejects.toThrow(
    "Upload failed",
  );
  // A fresh Save in B uploads the kept file to B; A's upload is never reused.
  view.rerender(<Harness community="https://b.example" />);
  await expect(act(() => prepare("https://b.example"))).resolves.toBe(
    "https://images.example/b-face",
  );
  const [first, second] = vi.mocked(uploadAvatar).mock.calls;
  expect(first?.[1]).toBe("https://a.example");
  expect(second?.[1]).toBe("https://b.example");
  expect(await second?.[0].text()).toBe(await first?.[0].text());
  expect(image).toHaveBeenCalledOnce();
});

it("uploads to the community Save names, not the one the picker shows", async () => {
  vi.mocked(uploadAvatar).mockResolvedValue("https://images.example/face");
  const { Harness, prepare, choose } = pickerHarness();
  const view = render(<Harness community="https://a.example" />);
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  choose("red");
  expect(await screen.findByText("picked")).toBeInTheDocument();
  view.rerender(<Harness community="https://b.example" />);
  await act(() => prepare("https://a.example"));
  expect(vi.mocked(uploadAvatar).mock.calls[0]?.[1]).toBe("https://a.example");
});

it("asks for a community on a source's tab when none is selected", async () => {
  const { Harness } = pickerHarness();
  render(<Harness community="" />);
  expect(
    screen.getByText("Select a community to use an emoji avatar."),
  ).not.toBeVisible();
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  expect(
    screen.getByText("Select a community to use this avatar."),
  ).toBeVisible();
});

it("loads a lazy source inside its tab, keeping the picker on screen", async () => {
  const made = faces();
  let load: () => void = () => {};
  const loaded = new Promise<void>((resolve) => (load = resolve));
  let loadIcon: () => void = () => {};
  const iconLoaded = new Promise<void>((resolve) => (loadIcon = resolve));
  const component = lazy(async () => {
    await loaded;
    return { default: made.source.component };
  });
  const icon = lazy(async () => {
    await iconLoaded;
    return { default: () => <svg aria-label="Faces icon" /> };
  });
  const LazyIcon = icon;
  const { Harness } = pickerHarness({
    ...made,
    source: Object.freeze({ ...made.source, component, icon: <LazyIcon /> }),
  });
  render(<Harness community="https://a.example" />);
  // The icon loads inside its tab: the picker is on screen meanwhile.
  expect(screen.getByRole("tab", { name: "Gloopies" })).toBeInTheDocument();
  await act(async () => loadIcon());
  expect(await screen.findByLabelText("Faces icon")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: "Faces" }));
  // The component loads inside its tab: the tab is selected meanwhile, not
  // held back on the one before.
  expect(screen.getByRole("tab", { name: "Faces" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.queryByRole("button", { name: /Red face/ })).toBeNull();
  await act(async () => load());
  expect(
    await screen.findByRole("button", { name: /Red face/ }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Faces icon")).toBeInTheDocument();
});
