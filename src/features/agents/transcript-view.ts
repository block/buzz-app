import { useSyncExternalStore } from "react";

const TRANSCRIPT_VIEWS = [
  "summary",
  "thinking",
  "expanded",
  "collapsed",
] as const;

/** Which of a transcript's steps start open. */
export type TranscriptView = (typeof TRANSCRIPT_VIEWS)[number];

/** Default view on this device when no choice is saved. */
export const DEFAULT_TRANSCRIPT_VIEW: TranscriptView = "summary";

/** A new object each time the viewer chooses, even the same view again. */
export type TranscriptChoice = Readonly<{ view: TranscriptView }>;

const preferenceKey = "buzz-transcript-view.v1";
const listeners = new Set<() => void>();
let current: TranscriptChoice | undefined;
let isUnsaved = false;

function isTranscriptView(value: string | null): value is TranscriptView {
  return (
    value !== null && (TRANSCRIPT_VIEWS as readonly string[]).includes(value)
  );
}

function savedView(): TranscriptView {
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (isTranscriptView(saved)) return saved;
  } catch {
    // Without storage the default applies.
  }
  return DEFAULT_TRANSCRIPT_VIEW;
}

function transcriptChoice() {
  current ??= { view: savedView() };
  return current;
}

function notify() {
  for (const listener of listeners) listener();
}

export function setTranscriptView(view: TranscriptView) {
  current = { view };
  try {
    localStorage.setItem(preferenceKey, view);
    isUnsaved = false;
  } catch {
    // The choice still holds until the app closes.
    isUnsaved = true;
  }
  notify();
}

/** Another window chose. */
function storage({ key }: StorageEvent) {
  if (key !== preferenceKey && key !== null) return;
  current = undefined;
  isUnsaved = false;
  notify();
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    // Another window may have chosen while no transcript here was listening.
    const saved = savedView();
    if (!isUnsaved && current?.view !== saved) current = { view: saved };
    window.addEventListener("storage", storage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", storage);
  };
}

/** This device's choice for every transcript. */
export const useTranscriptChoice = () =>
  useSyncExternalStore(subscribe, transcriptChoice, transcriptChoice);
