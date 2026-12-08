import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { communityMedia } from "../../src/features/profiles/avatar-upload";
import { useChatAvatar } from "../../src/features/profiles/use-chat-avatar";
import { Avatar } from "../../src/shared/design-system/ui/Avatar";
import "../../src/shared/styles/globals.css";

const community = "https://community.example";
const picture = `${community}/media/${"a".repeat(64)}.webp`;
const media = communityMedia(community);
const still = media(picture, "small");

function Fixture() {
  const [responding, setResponding] = useState(false);
  const src = useChatAvatar(picture, media, responding);
  return (
    <main>
      <button type="button" onClick={() => setResponding(true)}>
        Start response
      </button>
      <Avatar
        src={src}
        fallbackSrc={still}
        alt="Responding agent"
        fallback="Agent"
        artworkSurface="transparent"
        shape="squircle"
        loading="eager"
      />
    </main>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <Fixture />
    </StrictMode>,
  );
