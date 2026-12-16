// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  noAvatarSources,
  stubAvatarBrowserApis,
} from "../../features/agents/avatar-testing";
stubAvatarBrowserApis();
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createRef } from "react";
import type {
  Agent,
  Agents,
  RegisteredAgentAvatarSource,
} from "../../features/agents/service";
import {
  croppedAvatar,
  uploadAvatar,
} from "../../features/profiles/avatar-upload";
import { AgentIdentityDialog } from "./AgentIdentityDialog";

vi.mock("../../features/profiles/avatar-upload", async (actual) => ({
  ...(await actual<typeof import("../../features/profiles/avatar-upload")>()),
  uploadAvatar: vi.fn(),
  croppedAvatar: vi.fn(),
  emojiAvatar: vi.fn(),
  paintEmojiAvatar: vi.fn(),
}));

// jsdom decodes no images; each upload is a decoded square.
vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
  100,
);
vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(
  100,
);
HTMLImageElement.prototype.decode = () => Promise.resolve();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sources = [];
});

let sources: readonly RegisteredAgentAvatarSource[] = [];

const picture = "https://images.example/current.png";

// Uploads are content-addressed, so re-uploading returns the current URL.
const reupload = (...later: string[]) => {
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:upload"),
      revokeObjectURL: vi.fn(),
    }),
  );
  for (const url of [picture, ...later])
    vi.mocked(uploadAvatar).mockResolvedValueOnce(url);
  const agents = {
    save: vi.fn(async () => {}),
    ...noAvatarSources,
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
          name: "Ada",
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
  fireEvent.change(screen.getByLabelText("Upload an image"), {
    target: {
      files: [new File(["image"], "image.png", { type: "image/png" })],
    },
  });
  return { agents, onClose };
};

it("saves a reframed upload of the agent's current picture", async () => {
  const cropped = new File(["crop"], "avatar.png", { type: "image/png" });
  vi.mocked(croppedAvatar).mockResolvedValueOnce(cropped);
  const { agents, onClose } = reupload("https://images.example/cropped.png");
  const save = screen.getByRole("button", { name: "Save changes" });
  fireEvent.change(await screen.findByRole("slider", { name: "Zoom" }), {
    target: { value: "2" },
  });
  expect(save).toBeEnabled();
  await userEvent.click(save);
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/cropped.png",
    }),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

// A source with a prompt inside the dialog's form. It picks, then takes the
// pick back with null, as the Gloopie Creator's Make another does.
const creator: RegisteredAgentAvatarSource = Object.freeze({
  id: "creator",
  key: "fixture.creator/creator",
  pluginId: "fixture.creator",
  revision: "bundled",
  title: "Creator",
  icon: null,
  image: async (seed: string) => new Blob([seed], { type: "image/png" }),
  component: (props) => (
    <>
      <input aria-label="Description" />
      <button type="button" onClick={() => props.choose("cactus")}>
        Pick
      </button>
      <button type="button" onClick={() => props.choose(null)}>
        Make another
      </button>
    </>
  ),
});

/** On the Creator's tab Save is off until a pick and off again once it is
 * taken back; no Enter, submit or click then saves the choice beneath. */
const pickThenTakeBack = async (agents: { save: ReturnType<typeof vi.fn> }) => {
  const save = screen.getByRole("button", { name: "Save changes" });
  await userEvent.click(screen.getByRole("tab", { name: "Creator" }));
  expect(save).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Pick" }));
  await waitFor(() => expect(save).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Make another" }));
  await waitFor(() => expect(save).toBeDisabled());
  const uploads = vi.mocked(uploadAvatar).mock.calls.length;
  const crops = vi.mocked(croppedAvatar).mock.calls.length;
  await userEvent.type(screen.getByLabelText("Description"), "{Enter}");
  const form = (save as HTMLButtonElement).form;
  if (form) fireEvent.submit(form);
  fireEvent.click(save);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(agents.save).not.toHaveBeenCalled();
  expect(uploadAvatar).toHaveBeenCalledTimes(uploads);
  expect(croppedAvatar).toHaveBeenCalledTimes(crops);
  return save;
};

it("keeps Save off on a source's tab with no pick over an emoji", async () => {
  sources = [creator];
  const { agents } = reupload();
  await userEvent.click(screen.getByRole("tab", { name: "Emoji" }));
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  const save = await pickThenTakeBack(agents);
  // The emoji is still the draft: its tab brings it back.
  await userEvent.click(screen.getByRole("tab", { name: "Emoji" }));
  expect(save).toBeEnabled();
});

it("keeps Save off on a source's tab with no pick over a reframed upload", async () => {
  sources = [creator];
  const { agents } = reupload();
  fireEvent.change(await screen.findByRole("slider", { name: "Zoom" }), {
    target: { value: "2" },
  });
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  await pickThenTakeBack(agents);
});

it("returns from a source's tab to the reframed upload, crop intact", async () => {
  sources = [creator];
  const cropped = new File(["crop"], "avatar.png", { type: "image/png" });
  vi.mocked(croppedAvatar).mockResolvedValueOnce(cropped);
  const { agents } = reupload("https://images.example/cropped.png");
  fireEvent.change(await screen.findByRole("slider", { name: "Zoom" }), {
    target: { value: "2" },
  });
  const save = screen.getByRole("button", { name: "Save changes" });
  await userEvent.click(screen.getByRole("tab", { name: "Creator" }));
  expect(save).toBeDisabled();
  const picker = vi.spyOn(
    screen.getByLabelText("Upload an image") as HTMLInputElement,
    "click",
  );
  const upload = screen.getByRole("tab", {
    name: "Upload image",
  });
  await userEvent.click(upload);
  // The edited upload is back as framed; no file dialog opened over it.
  expect(picker).not.toHaveBeenCalled();
  expect(await screen.findByRole("slider", { name: "Zoom" })).toHaveValue("2");
  await waitFor(() => expect(save).toBeEnabled());
  // Upload again, on its own tab, chooses a new file.
  await userEvent.click(upload);
  expect(picker).toHaveBeenCalledOnce();
  await userEvent.click(save);
  await waitFor(() =>
    expect(agents.save).toHaveBeenCalledExactlyOnceWith("a".repeat(64), {
      picture: "https://images.example/cropped.png",
    }),
  );
  expect(croppedAvatar).toHaveBeenCalledOnce();
  expect(vi.mocked(croppedAvatar).mock.calls[0]?.[1]).toMatchObject({
    zoom: 2,
  });
  expect(vi.mocked(uploadAvatar).mock.calls.at(-1)?.[0]).toBe(cropped);
});

it("keeps Save off on a source's tab with no pick over a new upload", async () => {
  sources = [creator];
  vi.mocked(uploadAvatar).mockResolvedValueOnce(
    "https://images.example/new.png",
  );
  const { agents } = reupload();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled(),
  );
  await pickThenTakeBack(agents);
  vi.mocked(uploadAvatar).mockReset();
});

it("keeps Save off when the framing returns to the original", async () => {
  reupload();
  const save = screen.getByRole("button", { name: "Save changes" });
  const zoom = await screen.findByRole("slider", { name: "Zoom" });
  const frame = screen.getByRole("application", { name: "Image position" });
  // A square image at full size has no room to pan.
  fireEvent.keyDown(frame, { key: "ArrowRight" });
  expect(save).toBeDisabled();
  fireEvent.change(zoom, { target: { value: "2" } });
  fireEvent.keyDown(frame, { key: "ArrowRight" });
  expect(save).toBeEnabled();
  fireEvent.change(zoom, { target: { value: "1" } });
  expect(save).toBeDisabled();
});
