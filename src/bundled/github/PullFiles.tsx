import {
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  CaretRightIcon,
} from "../../shared/design-system/icons/index";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import {
  LazyDiffViewer as DiffViewer,
  scrollParent,
} from "../diffs/LazyDiffViewer";
import { parsePatch } from "../diffs/parse";
import type { GitHubCli, GitHubDiff } from "./gh";
import { readPullFileViews, setPullFileViewed } from "./file-review";
import { readable } from "./object";
import styles from "./GitHub.module.css";

/** One patch per file, so a file the parser cannot render falls back to raw
 * text without taking the rest of the diff with it. */
export function splitPatch(content: string): string[] {
  return content.split(/^(?=diff --git )/m).filter((part) => part.trim());
}

const gitEscapes = {
  a: "07",
  b: "08",
  t: "09",
  n: "0a",
  v: "0b",
  f: "0c",
  r: "0d",
  '"': "22",
  "\\": "5c",
} as const;

function gitPath(quoted: string) {
  if (!quoted.startsWith('"') || !quoted.endsWith('"')) return quoted;
  // Git quotes control characters and emits non-ASCII UTF-8 bytes as octal.
  const encoded = quoted
    .slice(1, -1)
    .replace(
      /%|\\([0-3][0-7]{2}|[abtnvfr"\\])/g,
      (_, escaped: string | undefined) => {
        if (!escaped) return "%25";
        const hex =
          gitEscapes[escaped as keyof typeof gitEscapes] ??
          Number.parseInt(escaped, 8).toString(16).padStart(2, "0");
        return `%${hex}`;
      },
    );
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

function describeFile(content: string, index: number) {
  // Match Git's metadata directly. A path can contain spaces, even in a
  // binary patch or a patch too large for the diff renderer to parse.
  const moved = /^(?:rename|copy) from (.+)\n(?:rename|copy) to (.+)$/m.exec(
    content,
  );
  const same = /^diff --git a\/([^"\n]+) b\/\1(?:\n|$)/.exec(content)?.[1];
  const quoted = /^diff --git "a\/(.+)" "b\/\1"(?:\n|$)/.exec(content)?.[1];
  const from = moved?.[1] && gitPath(moved[1]);
  const path = moved?.[2]
    ? gitPath(moved[2])
    : (same ?? (quoted && gitPath(`"${quoted}"`)));
  const files = parsePatch(content);
  let additions = 0;
  let deletions = 0;
  for (const hunk of files?.[0]?.hunks ?? []) {
    for (const change of hunk.changes) {
      if (change.type === "insert") additions++;
      if (change.type === "delete") deletions++;
    }
  }
  return {
    content,
    files,
    path,
    name:
      from && path ? `${from} → ${path}` : path || `File change ${index + 1}`,
    additions,
    deletions,
  };
}

type Review = { gh: GitHubCli; id: string };

function PullFile({
  file,
  initialViewed,
  saveViewed,
  visible,
}: {
  file: ReturnType<typeof describeFile>;
  initialViewed: boolean | undefined;
  saveViewed: ((path: string, viewed: boolean) => Promise<void>) | undefined;
  visible: boolean;
}) {
  const bodyId = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const [saved, setSaved] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const viewed = saved ?? initialViewed;
  const open = expanded ?? !viewed;
  const toggleLabel = `${open ? "Collapse" : "Expand"} ${file.name}`;
  async function changeViewed(next: boolean) {
    if (saving || !saveViewed || !file.path) return;
    setSaving(true);
    setError(undefined);
    try {
      await saveViewed(file.path, next);
      setSaved(next);
      setExpanded(!next);
    } catch (failure) {
      setError(readable(failure).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <figure className={styles.fileChange} aria-label={file.name}>
      <figcaption className={styles.fileChangeHeader}>
        <IconButton
          size="xs"
          icon={
            open ? <CaretDownIcon size={16} /> : <CaretRightIcon size={16} />
          }
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setExpanded(!open)}
        />
        <span className={styles.fileChangeName} title={file.name}>
          {file.name}
        </span>
        {(file.additions > 0 || file.deletions > 0) && (
          <span className={styles.fileChangeCounts}>
            {file.additions > 0 && (
              <span className={styles.additions}>+{file.additions}</span>
            )}
            {file.deletions > 0 && (
              <span className={styles.deletions}>−{file.deletions}</span>
            )}
          </span>
        )}
        {viewed !== undefined && (
          <Checkbox
            size="sm"
            label="Viewed"
            aria-label={`Viewed: ${file.name}`}
            aria-disabled={saving}
            checked={viewed}
            onCheckedChange={(next) => void changeViewed(next)}
          />
        )}
      </figcaption>
      {error && (
        <p role="alert" className={styles.fileViewNotice}>
          {error}
        </p>
      )}
      <div id={bodyId} hidden={!open}>
        {open && (
          <DiffViewer
            content={file.content}
            files={file.files}
            visible={visible}
            hideFileHeader
          />
        )}
      </div>
    </figure>
  );
}

/** Keeps the reader's place while files above it change height, as they draw
 * near view or swap raw text for highlighted code. WebKit's own scroll
 * anchoring ran away here (each drawn file pushed the view further down), so
 * the list opts out of it and this does the same job in every engine. */
function useHoldPlace(list: RefObject<HTMLElement | null>, parts: unknown) {
  useEffect(() => {
    const element = list.current;
    if (!element || !parts || typeof ResizeObserver === "undefined") return;
    const heights = new WeakMap<Element, number>();
    const observer = new ResizeObserver((entries) => {
      if (!element.getClientRects().length) return;
      const scroller = scrollParent(element);
      const top = scroller?.getBoundingClientRect().top ?? 0;
      let moved = 0;
      let shift = 0;
      // Document order: each file's old bottom is its bottom now, less what
      // it and the files above it grew by.
      for (const entry of [...entries].sort((a, b) =>
        a.target.compareDocumentPosition(b.target) &
        Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
      )) {
        const height = entry.target.getBoundingClientRect().height;
        const before = heights.get(entry.target);
        heights.set(entry.target, height);
        if (before === undefined || height === before) continue;
        moved += height - before;
        if (entry.target.getBoundingClientRect().bottom - moved <= top)
          shift += height - before;
      }
      if (shift) (scroller ?? document.scrollingElement)?.scrollBy(0, shift);
    });
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [list, parts]);
}

/** A pull request's Files changed, read for the base and head it names. */
export function PullFiles({
  url,
  pull,
  diff,
  review,
  visible = true,
}: {
  url: string;
  pull: Parameters<GitHubDiff>[0];
  diff: GitHubDiff;
  review?: Review | undefined;
  visible?: boolean | undefined;
}) {
  const { repository, base, head, merged } = pull;
  const [result, setResult] = useState<string | Error>();
  useEffect(() => {
    const controller = new AbortController();
    diff({ repository, base, head, merged }, controller.signal).then(
      (content) => {
        if (!controller.signal.aborted) setResult(content);
      },
      (failure) => {
        if (!controller.signal.aborted) setResult(readable(failure));
      },
    );
    return () => controller.abort();
  }, [diff, repository, base, head, merged]);
  const parts = useMemo(
    () =>
      typeof result === "string"
        ? splitPatch(result).map(describeFile)
        : undefined,
    [result],
  );
  const gh = review?.gh;
  const id = review?.id;
  const [viewed, setViewed] = useState<
    { files: Map<string, boolean>; signal: AbortSignal } | Error
  >();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts a fresh read.
  useEffect(() => {
    if (!gh || !id) return;
    const controller = new AbortController();
    void readPullFileViews(gh, id, head, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setViewed({ files: data, signal: controller.signal });
      },
      (failure) => {
        if (!controller.signal.aborted) setViewed(readable(failure));
      },
    );
    return () => controller.abort();
  }, [gh, id, head, attempt]);
  const reviewState = viewed instanceof Error ? undefined : viewed;
  const saveViewed =
    gh && id && reviewState
      ? (path: string, next: boolean) =>
          setPullFileViewed(gh, id, head, path, next, reviewState.signal)
      : undefined;
  const list = useRef<HTMLDivElement>(null);
  useHoldPlace(list, parts);
  return (
    <LoadingRegion
      pending={result === undefined}
      label="Loading changes from GitHub…"
      feedback={
        result instanceof Error ? (
          <div role="alert">
            <p>{result.message}</p>
            <a
              className={styles.external}
              href={`${url}/files`}
              target="_blank"
              rel="noreferrer"
            >
              Open on GitHub <ArrowSquareOutIcon size={14} />
            </a>
          </div>
        ) : undefined
      }
    >
      {parts &&
        (parts.length ? (
          <>
            {viewed instanceof Error && (
              <div className={styles.fileViewNotice}>
                <span role="status">
                  Couldn’t load Viewed status. {viewed.message}
                </span>
                <Button
                  size="sm"
                  onClick={() => {
                    setViewed(undefined);
                    setAttempt((current) => current + 1);
                  }}
                >
                  Retry
                </Button>
              </div>
            )}
            <div ref={list} className={styles.files}>
              {parts.map((file, index) => (
                <PullFile
                  // biome-ignore lint/suspicious/noArrayIndexKey: A file's patch can repeat; its place in this diff cannot.
                  key={index}
                  file={file}
                  initialViewed={
                    file.path ? reviewState?.files.get(file.path) : undefined
                  }
                  saveViewed={saveViewed}
                  visible={visible}
                />
              ))}
            </div>
          </>
        ) : (
          <p className={styles.files}>No file changes.</p>
        ))}
    </LoadingRegion>
  );
}
