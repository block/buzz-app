import type { Attachment } from "../../../src/features/relay/contracts";
import { encodeVoiceNoteWav } from "../../../src/bundled/voice-notes/voiceNoteWav";
import portrait from "../attachment-media/portrait.png";
import video from "../message-gallery/assets/sample.mp4";

// Local stand-ins only: generated pictures, a generated tone and fixture files.
const sources = new Map<string, string>();
const at = (name: string) =>
  `https://media.example.com/${encodeURIComponent(name)}`;

function picture(label: string, width: number, height: number, hue: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const draw = canvas.getContext("2d");
  if (draw) {
    const sky = draw.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, `hsl(${hue} 70% 72%)`);
    sky.addColorStop(1, `hsl(${hue + 40} 60% 52%)`);
    draw.fillStyle = sky;
    draw.fillRect(0, 0, width, height);
    draw.fillStyle = `hsl(${hue + 180} 45% 35% / 0.55)`;
    draw.beginPath();
    draw.moveTo(0, height);
    draw.lineTo(width * 0.35, height * 0.55);
    draw.lineTo(width * 0.6, height * 0.78);
    draw.lineTo(width * 0.82, height * 0.5);
    draw.lineTo(width, height * 0.7);
    draw.lineTo(width, height);
    draw.fill();
    draw.fillStyle = "hsl(48 100% 85%)";
    draw.beginPath();
    draw.arc(width * 0.78, height * 0.25, Math.min(width, height) * 0.08, 0, 7);
    draw.fill();
    draw.fillStyle = "rgb(255 255 255 / 0.92)";
    draw.font = `600 ${Math.round(Math.min(width, height) / 9)}px Inter Variable, sans-serif`;
    draw.fillText(label, width * 0.06, height * 0.16);
  }
  return canvas.toDataURL("image/jpeg", 0.85);
}

function image(
  label: string,
  width: number,
  height: number,
  hue: number,
): Attachment {
  const url = at(`${label}.jpg`);
  sources.set(url, picture(label, width, height, hue));
  return {
    url,
    name: `${label}.jpg`,
    mime: "image/jpeg",
    kind: "image",
    dimensions: { width, height },
  };
}

export const photos = {
  landscape: image("Landscape", 1600, 900, 200),
  portrait: image("Portrait", 900, 1200, 320),
  square: image("Square", 1000, 1000, 140),
  panorama: image("Panorama", 2400, 800, 30),
  tall: image("Tall", 720, 1280, 260),
};
sources.set(at("Photo.png"), portrait);
export const realPortrait: Attachment = {
  url: at("Photo.png"),
  name: "Photo.png",
  mime: "image/png",
  kind: "image",
  dimensions: { width: 564, height: 1002 },
};
export const many = Array.from({ length: 8 }, (_, i) =>
  image(`Photo ${i + 1}`, i % 3 ? 1200 : 900, i % 3 ? 900 : 1200, i * 45),
);

sources.set(at("Screen recording.mp4"), video);
export const clip: Attachment = {
  url: at("Screen recording.mp4"),
  name: "Screen recording.mp4",
  mime: "video/mp4",
  kind: "video",
  duration: 2,
  dimensions: { width: 640, height: 360 },
};

const file = (name: string, mime: string): Attachment => {
  const url = at(name);
  sources.set(url, url);
  return { url, name, mime, kind: "file", size: 963584 };
};
export const files = {
  pdf: file("Product brief.pdf", "application/pdf"),
  sheet: file(
    "Quarterly forecast.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ),
  zip: file("Review assets.zip", "application/zip"),
  long: file(
    "A very long filename that has to truncate without hiding anything.csv",
    "text/csv",
  ),
};

const wav = encodeVoiceNoteWav(
  [Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i / 24) * 0.08)],
  24000,
);
const tone = URL.createObjectURL(
  new Blob([new Uint8Array(wav)], { type: "audio/wav" }),
);
export const waveform = [10, 20, 60, 90, 40, 20, 50, 80, 100, 30, 10, 60, 20];
sources.set(at("Voice note.wav"), tone);
sources.set(at("Sample tone.wav"), tone);
export const voice: Attachment = {
  url: at("Voice note.wav"),
  name: "Voice note.wav",
  mime: "audio/wav",
  kind: "audio",
  voiceNote: true,
  waveform,
  duration: 2,
};
export const audio: Attachment = {
  url: at("Sample tone.wav"),
  name: "Sample tone.wav",
  mime: "audio/wav",
  kind: "audio",
  duration: 2,
};

/** Attachments a fictional plugin draws: one per sizing behavior plugins show. */
const plugin = (name: string, mime: string): Attachment => {
  const url = at(name);
  sources.set(url, url);
  return { url, name, mime, kind: "file", size: 2048 };
};
export const cards = {
  fixed: plugin("Design sync.room", "application/vnd.example.room"),
  snippet: plugin("Launch notes.md", "text/markdown"),
  growing: plugin("Ticket 482.ticket", "application/vnd.example.ticket"),
  tall: plugin("Lunch poll.poll", "application/vnd.example.poll"),
};

export const media = (url: string) => sources.get(url);

export type Scenario = Readonly<{
  id: string;
  group:
    | "Media"
    | "Files"
    | "Links"
    | "Mixed"
    | "Audio"
    | "Plugins"
    | "Outside the rail";
  title: string;
  note: string;
  text: string;
  attachments: readonly Attachment[];
  /** Shown under the rail, where reactions and the thread summary sit. */
  reactions?: readonly string[];
  replies?: number;
}>;

export const scenarios: readonly Scenario[] = [
  {
    id: "one-photo",
    group: "Media",
    title: "One photo",
    note: "Media only, so the rail is large.",
    text: "Sunset from the roof",
    attachments: [photos.landscape],
  },
  {
    id: "two-photos",
    group: "Media",
    title: "Two photos",
    note: "One height, each as wide as its shape (#5108's tiling).",
    text: "Before and after",
    attachments: [photos.landscape, realPortrait],
  },
  {
    id: "three-photos",
    group: "Media",
    title: "Three photos",
    note: "Fits the column, so nothing scrolls.",
    text: "Three angles",
    attachments: [photos.portrait, photos.square, photos.panorama],
  },
  {
    id: "eight-photos",
    group: "Media",
    title: "Eight photos",
    note: "Today: a grid that collapses past four. Proposed: the rail scrolls.",
    text: "Offsite album",
    attachments: many,
  },
  {
    id: "video",
    group: "Media",
    title: "One video",
    note: "Plays inline in the rail, like today; the corner button opens Media Review.",
    text: "Repro of the bug",
    attachments: [clip],
  },
  {
    id: "photos-video",
    group: "Media",
    title: "Photos and a video",
    note: "Videos count as media, so the rail stays large.",
    text: "Trip highlights",
    attachments: [photos.square, clip, photos.tall],
  },
  {
    id: "one-file",
    group: "Files",
    title: "One file",
    note: "What a sent file looks like today.",
    text: "Here's the brief",
    attachments: [files.pdf],
  },
  {
    id: "files",
    group: "Files",
    title: "Several files",
    note: "Today: a vertical list. Proposed: cards in the small rail.",
    text: "Everything for the review",
    attachments: [files.pdf, files.sheet, files.zip, files.long],
  },
  {
    id: "links",
    group: "Links",
    title: "Three links",
    note: "Link cards only: the small rail (#5082 + #5099).",
    text: "Reading list: https://news.example.com/launch https://a.example.org/ https://b.example.org/",
    attachments: [],
  },
  {
    id: "empty-links",
    group: "Links",
    title: "Links that mostly find nothing",
    note: "#5099 hides empty cards beside one that found something.",
    text: "Some links: https://news.example.com/launch https://bare.example.org/ https://quiet.example.org/",
    attachments: [],
  },
  {
    id: "photo-link",
    group: "Mixed",
    title: "Photo and a link",
    note: "Mixed, so the rail is small; the photo becomes a thumbnail.",
    text: "Saw this today https://news.example.com/launch",
    attachments: [photos.landscape],
  },
  {
    id: "photos-file",
    group: "Mixed",
    title: "Photos and a file",
    note: "Attachments in the order they were added.",
    text: "Mockups and the spec",
    attachments: [photos.portrait, photos.square, files.pdf],
  },
  {
    id: "video-links",
    group: "Mixed",
    title: "Video and links",
    note: "Attachments first, then links. Play the video: the rail grows to large and stays there.",
    text: "Demo plus write-ups https://news.example.com/launch https://a.example.org/",
    attachments: [clip],
  },
  {
    id: "voice",
    group: "Audio",
    title: "Voice note",
    note: "Pinned: should players live in the rail? Shown in it here.",
    text: "Quick update",
    attachments: [voice],
  },
  {
    id: "audio",
    group: "Audio",
    title: "Audio file",
    note: "Pinned: should players live in the rail? Shown in it here.",
    text: "Rough mix",
    attachments: [audio],
  },
  {
    id: "voice-photo",
    group: "Audio",
    title: "Voice note and a photo",
    note: "Mixed, so small.",
    text: "Explaining this one",
    attachments: [photos.square, voice],
  },
  {
    id: "plugin-fixed",
    group: "Plugins",
    title: "Plugin card: fixed size",
    note: "Like the voice note, build and room cards: draws once at its final size.",
    text: "Hop in",
    attachments: [cards.fixed],
  },
  {
    id: "plugin-growing",
    group: "Plugins",
    title: "Plugin card: loads, then grows",
    note: "Declares large, so its rail is large from the first frame and loading moves nothing. Try Plugin slots and Replay loading.",
    text: "Can someone pick this up?",
    attachments: [cards.growing],
  },
  {
    id: "plugin-tall",
    group: "Plugins",
    title: "Plugin card: taller than the rail",
    note: "Declares large. Under fixed slots it clips and offers Show more.",
    text: "Vote by noon",
    attachments: [cards.tall],
  },
  {
    id: "plugin-snippet",
    group: "Plugins",
    title: "Plugin file card with an excerpt",
    note: "Wraps the host's file card, then opens an excerpt under it. Try Show excerpt.",
    text: "Notes from today",
    attachments: [cards.snippet],
  },
  {
    id: "plugin-links",
    group: "Plugins",
    title: "Plugin link cards",
    note: "A wider build card, a plugin that claims a link and draws nothing, and a tall approval form.",
    text: "Build https://ci.example.com/builds/1234 docs https://quiet.example.net/page and https://approvals.example.com/requests/7 plus https://news.example.com/launch",
    attachments: [],
  },
  {
    id: "everything",
    group: "Mixed",
    title: "Everything",
    note: "Photos, video, file, voice note, plugin card, then links.",
    text: "Status: https://news.example.com/launch https://a.example.org/ https://tracker.example.com/issues/42",
    attachments: [
      photos.landscape,
      photos.portrait,
      clip,
      files.pdf,
      voice,
      cards.fixed,
    ],
  },
  {
    id: "accessory",
    group: "Outside the rail",
    title: "Message accessory",
    note: "registerAccessory with placement message: beside reactions and the thread summary, under the rail. About 35 internal plugins draw here.",
    text: "Mockups for the export bug https://news.example.com/launch",
    attachments: [photos.landscape],
    reactions: ["👍", "🎉"],
    replies: 2,
  },
  {
    id: "full-body",
    group: "Outside the rail",
    title: "Whole message body",
    note: "registerMessage with ownsSurface: the plugin draws the message in place of the bubble. Attachments it doesn't claim still go to the rail.",
    text: "Weekly status: export fix shipped, rail demo up.",
    attachments: [photos.square, files.pdf],
  },
  {
    id: "chip",
    group: "Outside the rail",
    title: "Inline link chip",
    note: "registerLink draws the link inside the text. The card for the same link, if any, goes in the rail.",
    text: "Picking up https://tracker.example.com/issues/42 today",
    attachments: [],
  },
];
