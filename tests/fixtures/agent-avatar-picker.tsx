import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AgentAvatarPicker,
  type AvatarSelection,
  avatarPreparing,
} from "../../src/bundled/agents/AgentAvatarPicker";
import {
  agentAvatars,
  randomAgentAvatar,
} from "../../src/features/agents/avatar-packs";
import { AgentCard } from "../../src/bundled/agents/AgentCard";
import type { RegisteredAgentAvatarSource } from "../../src/features/agents/service";
import { bitties } from "../../src/bundled/bitties";
import { communityDestination } from "../../src/features/communities/destination";
import { Button } from "../../src/shared/design-system/ui/Button";
import { Input } from "../../src/shared/design-system/ui/Input";
import { SparklesIcon } from "../../src/shared/design-system/icons";
import { useKeyboardFocusVisibility } from "../../src/shared/design-system/useKeyboardFocusVisibility";
import { avatarMediaFixture } from "./avatar-media";
import "../../src/shared/styles/globals.css";

const community = "https://relay.example.test";
const media = avatarMediaFixture();
const pageFetch = window.fetch.bind(window);
const animation = "/tests/fixtures/attachment-media/animated.webp";
window.fetch = async (input, init) => {
  const url = String(input);
  // Media reads go to the network, where the walkthrough serves them.
  if (url.includes("/media?")) return pageFetch(input, init);
  const upload = await media.request(url, init);
  if (upload) return upload;
  if (url.endsWith("/register"))
    return Response.json(
      communityDestination(JSON.parse(String(init?.body)).url),
    );
  if (url.endsWith("/session"))
    return Response.json({
      viewer: "ab".repeat(32),
      relayAuthor: "ef".repeat(32),
      relayUrl: community,
      attachmentUploads: true,
    });
  throw new Error(`Unexpected fixture request: ${url}`);
};

// A fill-layout source that shows its own picks: a prompt, four still
// designs, then an animation to approve.
// shortcut: every design animates as gloopies-1; fine for one walkthrough.
const gloopie = "/tests/fixtures/attachment-media/gloopie.webp";
const designs = ["gloopies-1", "gloopies-2", "gloopies-5", "gloopies-9"].map(
  (id) => agentAvatars.find((avatar) => avatar.id === id)?.preview ?? "",
);
const animate = async () => {
  const bytes = new Uint8Array(await (await pageFetch(gloopie)).arrayBuffer());
  return new Blob([huge ? overCap(bytes) : bytes], { type: "image/webp" });
};
// `?huge` repeats the animation's frames past the 3.5 MiB playback cap, so
// the picker offers its still instead. `?broken` also claims a canvas too
// large to decode, so that still can't be made.
const huge = new URLSearchParams(location.search).has("huge");
const broken = new URLSearchParams(location.search).has("broken");
function overCap(webp: Uint8Array) {
  const chunks: Uint8Array[] = [];
  for (let at = 12; at + 8 <= webp.length; ) {
    const size = new DataView(webp.buffer, at + 4, 4).getUint32(0, true);
    const end = at + 8 + size + (size % 2);
    const chunk = webp.subarray(at, end);
    const frame = String.fromCharCode(...chunk.subarray(0, 4)) === "ANMF";
    for (let copy = 0; copy < (frame ? 32 : 1); copy++) chunks.push(chunk);
    at = end;
  }
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 12);
  const out = new Uint8Array(length);
  out.set(webp.subarray(0, 12));
  new DataView(out.buffer).setUint32(4, length - 8, true);
  let at = 12;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  // VP8X's canvas width and height, each less one, at their largest.
  if (broken) out.fill(0xff, 24, 30);
  return out;
}
function Creator({
  seed,
  disabled,
  choose,
}: {
  seed: string | undefined;
  disabled: boolean;
  choose(seed: string | null): void;
}) {
  const [prompt, setPrompt] = useState("");
  const [design, setDesign] = useState<number>();
  const [animation, setAnimation] = useState<string | "loading">();
  if (seed)
    return (
      <div className="space-y-3 p-4">
        <img src={designs[Number(seed)]} alt="Chosen design" width={160} />
        <p className="m-0 text-body-sm">This design animates once saved.</p>
        <Button
          onClick={() => {
            setAnimation(undefined);
            choose(null);
          }}
        >
          Back to picks
        </Button>
      </div>
    );
  if (animation && animation !== "loading" && design !== undefined)
    return (
      <div className="space-y-3 p-4">
        <img src={animation} alt="Animation preview" width={160} />
        <div className="flex gap-2">
          <Button variant="primary" onClick={() => choose(String(design))}>
            Use animation
          </Button>
          <Button onClick={() => setAnimation(undefined)}>Back to picks</Button>
        </div>
      </div>
    );
  return (
    <div className="space-y-3 p-4">
      <Input
        aria-label="Describe your avatar"
        placeholder="Describe your avatar"
        value={prompt}
        onValueChange={setPrompt}
      />
      <fieldset
        aria-label="Designs"
        className="m-0 grid grid-cols-4 gap-2 border-0 p-0"
      >
        {designs.map((src, index) => (
          <button
            key={src}
            type="button"
            aria-pressed={design === index}
            aria-label={`Design ${index + 1}`}
            className="rounded-lg border-2 border-transparent aria-pressed:border-current"
            onClick={() => setDesign(index)}
          >
            <img src={src} alt="" />
          </button>
        ))}
      </fieldset>
      <Button
        disabled={disabled || design === undefined}
        loading={animation === "loading"}
        onClick={async () => {
          setAnimation("loading");
          setAnimation(URL.createObjectURL(await animate()));
        }}
      >
        Animate
      </Button>
    </div>
  );
}

// `?bitties` adds the bundled Bitties source, as the app does once it is on.
// `?animated` adds a source whose one pick is an animated WebP.
// `?creator` adds the fill-layout Creator source above; `?huge` makes its
// animation too large to play, and Animated's pick that same animation.
const search = new URLSearchParams(location.search);
const sources: readonly RegisteredAgentAvatarSource[] = [
  ...(search.has("bitties")
    ? [
        Object.freeze({
          ...bitties,
          key: "buzz.bitties/bitties",
          pluginId: "buzz.bitties",
          revision: "bundled",
        }),
      ]
    : []),
  ...(search.has("animated")
    ? [
        Object.freeze({
          id: "animated",
          key: "example.animated/animated",
          pluginId: "example.animated",
          revision: "1",
          title: "Animated",
          icon: <svg aria-hidden="true" />,
          image: async () =>
            huge
              ? animate()
              : new Blob([await (await pageFetch(animation)).arrayBuffer()], {
                  type: "image/webp",
                }),
          component: ({ choose }: { choose(seed: string): void }) => (
            <Button onClick={() => choose("loop")}>Use animation</Button>
          ),
        }),
      ]
    : []),
  ...(search.has("creator")
    ? [
        Object.freeze({
          id: "creator",
          key: "example.creator/creator",
          pluginId: "example.creator",
          revision: "1",
          title: "Creator",
          icon: <SparklesIcon aria-hidden="true" />,
          layout: "fill" as const,
          image: animate,
          component: Creator,
        }),
      ]
    : []),
];

function Fixture() {
  useKeyboardFocusVisibility();
  const [selection, setSelection] = useState<AvatarSelection>(() => ({
    kind: "gloopie",
    picture: randomAgentAvatar().url,
  }));
  const [saved, setSaved] = useState<string>();
  const [saveError, setSaveError] = useState("");
  const [name, setName] = useState("Nova");
  const avatarRef = useRef<{
    prepare(destination: string | undefined): Promise<string>;
  }>(null);
  return (
    <main data-buzz-ui="" className="mx-auto max-w-sm space-y-4 p-4">
      <input
        aria-label="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <AgentAvatarPicker
        name={name}
        selection={selection}
        disabled={false}
        community={community}
        sources={sources}
        onChange={setSelection}
        onBusyChange={() => {}}
        avatarRef={avatarRef}
      />
      {/* Off while the dialog's Save would be: a still offered or in making. */}
      <Button
        disabled={avatarPreparing(selection)}
        onClick={async () => {
          // As the dialogs do: a refused Save says why.
          setSaveError("");
          try {
            const picture = (await avatarRef.current?.prepare(community)) ?? "";
            const file = media.display(picture);
            setSaved(file ? URL.createObjectURL(file) : picture);
          } catch (reason) {
            setSaveError(
              reason instanceof Error ? reason.message : String(reason),
            );
          }
        }}
      >
        Save
      </Button>
      {saveError && <p role="alert">{saveError}</p>}
      {saved &&
        (search.has("creator") ? (
          <AgentCard
            aria-label="Agent in use"
            agent={{ name, picture: saved }}
            community={community}
          />
        ) : (
          <img src={saved} alt="Saved avatar" width={128} height={128} />
        ))}
      <p>Agents introduce themselves with this avatar.</p>
    </main>
  );
}

// The walkthrough reads uploaded media back from this tab to serve it.
// `hugeAnimation` gives the sources' animation as a data URL, to upload.
Object.assign(window, {
  hugeAnimation: async () => dataUrl(await animate()),
  avatarMedia: (url: string) => {
    const file = media.display(url);
    return file && dataUrl(file);
  },
});
const dataUrl = (file: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });

const root = document.getElementById("root");
// Strict Mode, as the app runs in development: effects set up, clean up and
// set up again.
if (root)
  createRoot(root).render(
    <StrictMode>
      <Fixture />
    </StrictMode>,
  );
