import { useEffect, useState } from "react";
import type {
  ContributionReader,
  LinkPreviewRenderer,
  LinkPreviewSettings,
} from "../conversation/contracts";
import {
  type LinkDismissal,
  LinkDismissContext,
} from "../conversation/LinkLabelContext";
import { angleLinkEdit, linkAt } from "./link-forms";
import { LinkPreviews } from "./LinkPreviews";
import { httpsUrl, previewCards } from "./preview-links";

/** Previews wait for typing to pause, so a half-typed address is never read. */
export const SETTLE_MS = 600;

type Edit = Readonly<{ start: number; end: number; text: string }>;

/** The cards a draft's links will get once sent. A card's dismiss rewrites
 * its link to `<url>` in the draft, so the message goes out asking for no
 * preview and no reader ever sees one. */
export function ComposerLinkPreviews({
  text,
  current,
  registry,
  settings,
  onOpenLink,
  replace,
}: {
  text: string;
  /** The draft now, which may have moved on since `text` settled. */
  current(): string;
  registry: ContributionReader<LinkPreviewRenderer> | undefined;
  settings?: LinkPreviewSettings | undefined;
  onOpenLink(url: string): boolean;
  /** Applies one edit to the draft in place; false when it could not. */
  replace(edit: Edit): boolean;
}) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === settled) return;
    const timer = setTimeout(() => setSettled(text), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [text, settled]);
  if (!registry || !settled) return null;
  const dismiss = async (link: LinkDismissal) => {
    const target =
      "at" in link
        ? linkAt(settled, link.at, (url) => httpsUrl(url) === link.url)
        : link;
    const latest = current();
    const edit = target && angleLinkEdit(latest, target);
    if (!edit || !replace(edit))
      throw new Error("This link can’t be changed here.");
    setSettled(
      `${latest.slice(0, edit.start)}${edit.text}${latest.slice(edit.end)}`,
    );
  };
  return (
    <LinkDismissContext.Provider value={dismiss}>
      <LinkPreviews
        links={previewCards(settled)}
        messageId=""
        registry={registry}
        settings={settings}
        onOpenLink={onOpenLink}
      />
    </LinkDismissContext.Provider>
  );
}
