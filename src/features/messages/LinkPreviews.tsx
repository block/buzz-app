import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { resolveMatch, type Contribution } from "../../plugins/contributions";
import {
  ContributionBoundary,
  contributionKey,
} from "../conversation/ContributionBoundary";
import { LinkDismissContext } from "../conversation/LinkLabelContext";
import type {
  ContributionReader,
  LinkPreviewRenderer,
  LinkPreviewSettings,
  LinkPreviewStatus,
} from "../conversation/contracts";
import { useTargetOpener } from "../conversation/opener";
import { useDragScroll } from "../../shared/design-system/useDragScroll";
import { combineStatuses, linkPreviewStatus } from "./link-preview-status";
import type { PreviewLink } from "./preview-links";
import styles from "./LinkPreviews.module.css";

const none: readonly Contribution<LinkPreviewRenderer>[] = [];
const noSubscribe = () => () => {};
const noSnapshot = () => none;
const noStatuses = combineStatuses([]);

/** One card, with the host's opener for targets other than its link. */
function LinkPreviewCard({
  url,
  messageId,
  registry,
  renderer,
  open,
  dismiss,
}: {
  url: string;
  messageId: string | undefined;
  registry: ContributionReader<LinkPreviewRenderer>;
  renderer: Contribution<LinkPreviewRenderer>;
  open(): boolean;
  dismiss: (() => Promise<void>) | undefined;
}) {
  const opener = useTargetOpener<LinkPreviewRenderer>(registry, renderer);
  const props = { url, open, opener, dismiss };
  if (renderer.drafts) {
    const Preview = renderer.component;
    return <Preview {...props} messageId={messageId} />;
  }
  if (messageId === undefined) return null;
  const Preview = renderer.component;
  return <Preview {...props} messageId={messageId} />;
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Drawn by the host while a renderer reports `needs-setup`. It passes no
 * message content to the plugin and runs nothing; setup happens in Settings. */
function LinkPreviewSetup({
  url,
  title,
  onOpenSettings,
  onFocusedRemoval,
}: {
  url: string;
  title: string;
  onOpenSettings(): void;
  onFocusedRemoval(): void;
}) {
  const host = hostOf(url);
  const button = useRef<HTMLButtonElement>(null);
  const removed = useRef(onFocusedRemoval);
  removed.current = onFocusedRemoval;
  // Layout cleanup runs while the button is still attached, so it can tell
  // whether a status change is about to take keyboard focus with it.
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (node && node.ownerDocument.activeElement === node) removed.current();
    };
  }, []);
  return (
    <button
      ref={button}
      type="button"
      className={styles.setup}
      onClick={onOpenSettings}
      data-link-preview-setup
    >
      <span className={styles.setupTitle}>Set up {title} for previews</span>{" "}
      <span className={styles.setupDetail}>{host} · Open Settings</span>
    </button>
  );
}

/** Whether a card's wrapper holds anything but hidden elements. */
function draws(card: Element) {
  return [...card.childNodes].some((node) =>
    node instanceof HTMLElement ? !node.hidden : !!node.textContent?.trim(),
  );
}

function shownWithin(element: HTMLElement, root: HTMLElement): boolean {
  if (element.closest("[inert], [aria-hidden='true']")) return false;
  const view = root.ownerDocument.defaultView;
  if (!view) return false;
  const { visibility } = view.getComputedStyle(element);
  if (visibility === "hidden" || visibility === "collapse") return false;
  for (
    let node: HTMLElement | null = element;
    node && node !== root;
    node = node.parentElement
  ) {
    if (node.hidden || view.getComputedStyle(node).display === "none")
      return false;
  }
  return true;
}

export function LinkPreviews({
  links,
  messageId,
  registry,
  onOpenLink,
  settings,
}: {
  links: readonly PreviewLink[];
  /** Absent for a draft's links, which draw only renderers that set `drafts`. */
  messageId?: string | undefined;
  registry: ContributionReader<LinkPreviewRenderer> | undefined;
  onOpenLink(url: string): boolean;
  /** Plugin Settings cards; without them, renderers that need setup draw no card. */
  settings?: LinkPreviewSettings | undefined;
}) {
  const renderers = useSyncExternalStore(
    registry?.subscribe ?? noSubscribe,
    registry?.snapshot ?? noSnapshot,
    registry?.snapshot ?? noSnapshot,
  );
  // Cards whose renderer currently draws nothing; they take no place in the row.
  const [blank, setBlank] = useState("");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const dismissLink = useContext(LinkDismissContext);
  const matched = links.flatMap(({ url, at }) => {
    // The draft shows the card the sent message will, or none: a renderer
    // that skips drafts must not hand its link to a catch-all behind it.
    const renderer = resolveMatch(renderers, url);
    return renderer && (messageId !== undefined || renderer.drafts)
      ? [{ url, at, renderer }]
      : [];
  });
  const distinct = [...new Set(matched.map(({ renderer }) => renderer))];
  const identity = distinct.map(contributionKey).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity names exactly the registrations in distinct.
  const statuses = useMemo(
    () =>
      registry
        ? combineStatuses(
            distinct.map((renderer) => linkPreviewStatus(registry, renderer)),
          )
        : noStatuses,
    [registry, identity],
  );
  const snapshot = useSyncExternalStore(
    statuses.subscribe,
    statuses.get,
    statuses.get,
  );
  const read = snapshot.split(",");
  const statusOf = new Map(
    distinct.map((renderer, index) => [
      renderer,
      (read[index] ?? "checking") as LinkPreviewStatus,
    ]),
  );
  const sections = distinct.map((renderer) =>
    renderer.settings ? `${renderer.pluginId}/${renderer.settings}` : "",
  );
  const readSettings = () =>
    sections
      .map((section) => (section && settings?.has(section) ? "1" : "0"))
      .join("");
  const available = useSyncExternalStore(
    settings?.subscribe ?? noSubscribe,
    readSettings,
    readSettings,
  );
  const sectionOf = new Map(
    distinct.flatMap((renderer, index) => {
      const section = sections[index];
      return section && available[index] === "1" ? [[renderer, section]] : [];
    }),
  );
  const cards = matched.flatMap(({ url, at, renderer }) => {
    const status = statusOf.get(renderer) ?? "checking";
    if (status === "checking") return [];
    if (status === "needs-setup" && !sectionOf.has(renderer)) return [];
    return [
      { url, at, renderer, status, key: `${contributionKey(renderer)}:${url}` },
    ];
  });
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const measure = () =>
      setBlank(
        [
          ...root.querySelectorAll<HTMLElement>(
            ":scope > [data-link-preview-card]",
          ),
        ]
          .filter((card) => !draws(card))
          .map((card) => card.dataset.linkPreviewCard)
          .join("\n"),
      );
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    return () => observer.disconnect();
  });
  const drag = useDragScroll();
  const focusLost = useRef(false);
  // A card that leaves while focused hands focus back here.
  const [guardFocus] = useState(() => (node: HTMLElement | null) => () => {
    if (node?.contains(node.ownerDocument.activeElement))
      focusLost.current = true;
  });
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    const root = container.current;
    if (!root) return;
    const active = root.ownerDocument.activeElement;
    if (active && active !== root.ownerDocument.body) return;
    const candidates = [
      ...root.querySelectorAll<HTMLElement>("[data-link-preview-setup]"),
      ...root.querySelectorAll<HTMLElement>(
        "a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])",
      ),
    ];
    for (const candidate of candidates) {
      if (!shownWithin(candidate, root)) continue;
      candidate.focus({ preventScroll: true });
      if (root.ownerDocument.activeElement === candidate) return;
    }
    root.focus({ preventScroll: true });
  });
  if (!registry || !matched.length) return null;
  // Blank cards stay mounted, so a card that draws again is seen at once.
  const blanks = new Set(blank.split("\n"));
  const drawn = cards.some(({ key }) => !blanks.has(key));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group, not a form fieldset, is where focus lands when a setup card goes away.
    <div
      ref={container}
      className={`${styles.previews} buzz-snap-row buzz-thin-scrollbar`}
      role="group"
      aria-label="Link previews"
      tabIndex={-1}
      data-link-previews={cards.length ? "" : undefined}
      data-drawn={drawn ? "" : undefined}
      {...drag}
    >
      {cards.map(({ url, at, renderer, status, key: cardKey }) => {
        const key = contributionKey(renderer);
        const section = sectionOf.get(renderer);
        if (status === "needs-setup" && settings && section) {
          return (
            <LinkPreviewSetup
              key={`setup:${key}:${url}`}
              url={url}
              title={renderer.title}
              onFocusedRemoval={() => {
                focusLost.current = true;
              }}
              onOpenSettings={() => {
                if (
                  registry.snapshot().includes(renderer) &&
                  settings.has(section)
                )
                  settings.open(section);
              }}
            />
          );
        }
        return (
          <div
            key={cardKey}
            ref={guardFocus}
            className={styles.card}
            hidden={blanks.has(cardKey)}
            data-link-preview-card={cardKey}
          >
            <ContributionBoundary fallback={null} resetIdentity={key}>
              <LinkPreviewCard
                url={url}
                messageId={messageId}
                registry={registry}
                renderer={renderer}
                open={() =>
                  live.current && registry.snapshot().includes(renderer)
                    ? onOpenLink(url)
                    : false
                }
                dismiss={
                  dismissLink && at !== undefined
                    ? () => dismissLink({ url, at })
                    : undefined
                }
              />
            </ContributionBoundary>
          </div>
        );
      })}
    </div>
  );
}
