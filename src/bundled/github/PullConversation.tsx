import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Field } from "../../shared/design-system/ui/Field";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { GitCommitIcon } from "../../shared/design-system/icons/index";
import { relativeTimestamp } from "../../shared/relative-timestamp";
import inlineStyles from "../../shared/InlineReference.module.css";
import { GitHubError, type GitHubCli } from "./gh";
import { GitHubBody } from "./GitHubBody";
import { readable } from "./object";
import type { PanelMemory } from "./panel-memory";
import {
  addComment,
  mergeEarlier,
  mergeNewest,
  readBody,
  readTimeline,
  visibleItems,
  type TimelineActor,
  type TimelineItem,
  type TimelinePage,
} from "./pull-timeline";
import styles from "./GitHub.module.css";

const verdicts = {
  APPROVED: "approved these changes",
  CHANGES_REQUESTED: "requested changes",
  COMMENTED: "reviewed",
  DISMISSED: "reviewed (dismissed)",
};

/** A pull request's conversation below its description, with a box for a
 * top-level comment. `version` changes whenever the panel's own read of the
 * pull request saw it change, or the panel changed it, and reads the newest
 * page again. */
export function PullConversation({
  gh,
  url,
  pull,
  subjectId,
  version,
  memory,
}: {
  gh: GitHubCli;
  url: string;
  pull: Readonly<{ owner: string; name: string; number: number }>;
  subjectId: string;
  version: string;
  memory: PanelMemory;
}) {
  const [page, setPage] = useState<TimelinePage>();
  const [error, setError] = useState<string>();
  const [reading, setReading] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const { owner, name, number } = pull;
  // Aborts every read when the panel goes.
  // Made in the effect, so StrictMode's second mount gets a fresh one.
  const unmounted = useRef<AbortController>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    unmounted.current = controller;
    return () => controller.abort();
  }, []);
  const live = useRef<AbortController>(undefined);
  const newest = useCallback(async () => {
    live.current?.abort();
    const controller = new AbortController();
    live.current = controller;
    const closed = unmounted.current?.signal;
    const signal = closed
      ? AbortSignal.any([controller.signal, closed])
      : controller.signal;
    setReading(true);
    try {
      const read = await readTimeline(
        gh,
        { owner, name, number },
        undefined,
        signal,
      );
      if (signal.aborted) return;
      setPage((shown) => mergeNewest(shown, read));
      setError(undefined);
    } catch (failure) {
      // A failed read again keeps what is shown.
      if (!signal.aborted) setError(readable(failure).message);
    } finally {
      if (!signal.aborted) setReading(false);
    }
  }, [gh, owner, name, number]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` names when to read again.
  useEffect(() => {
    void newest();
  }, [newest, version]);
  const earlierRead = useRef(false);
  async function loadEarlier() {
    const from = page?.before;
    if (!from || earlierRead.current) return;
    earlierRead.current = true;
    setEarlier(true);
    const signal = unmounted.current?.signal;
    try {
      const read = await readTimeline(
        gh,
        { owner, name, number },
        from,
        signal,
      );
      if (signal?.aborted) return;
      // A refresh that replaced the page during this read leaves it nothing
      // to join.
      setPage((shown) =>
        shown?.before === from ? mergeEarlier(shown, read) : shown,
      );
      setError(undefined);
    } catch (failure) {
      if (!signal?.aborted) setError(readable(failure).message);
    } finally {
      earlierRead.current = false;
      if (!signal?.aborted) setEarlier(false);
    }
  }
  // One read per body at a time, however many of its media expired at once.
  const bodies = useRef(new Map<string, Promise<void>>());
  const refreshBody = useCallback(
    (id: string) => {
      let read = bodies.current.get(id);
      if (!read) {
        read = readBody(gh, id, unmounted.current?.signal)
          .then((bodyHtml) => {
            // An empty answer keeps the links shown.
            if (!bodyHtml) return;
            setPage(
              (shown) =>
                shown && {
                  ...shown,
                  items: shown.items.map((item) =>
                    item.id === id && "bodyHtml" in item
                      ? { ...item, bodyHtml }
                      : item,
                  ),
                },
            );
          })
          .finally(() => bodies.current.delete(id));
        bodies.current.set(id, read);
      }
      return read;
    },
    [gh],
  );
  const items = page ? visibleItems(page.items) : [];
  return (
    <section className={styles.conversation} aria-label="Conversation">
      <h3 className={styles.conversationTitle}>Conversation</h3>
      <LoadingRegion
        pending={!page && reading}
        label="Loading conversation…"
        feedback={
          error && (
            <div role="alert">
              <p className={styles.pullActionError}>{error}</p>
              {!page && (
                <Button size="sm" onClick={() => void newest()}>
                  Retry
                </Button>
              )}
            </div>
          )
        }
      >
        {page?.before && (
          <Button
            size="sm"
            loading={earlier}
            onClick={() => void loadEarlier()}
          >
            Load earlier activity
          </Button>
        )}
        {!!items.length && (
          <ol className={styles.timeline}>
            {items.map((item) => (
              <TimelineEntry
                key={item.id}
                item={item}
                url={url}
                refreshBody={refreshBody}
              />
            ))}
          </ol>
        )}
      </LoadingRegion>
      {page &&
        (page.archived ? (
          <p className={styles.conversationNote}>
            This repository is archived, so it takes no new comments.
          </p>
        ) : (
          <>
            {page.locked && (
              <p className={styles.conversationNote}>
                This conversation is locked; only collaborators can comment.
              </p>
            )}
            <CommentComposer
              gh={gh}
              url={url}
              subjectId={subjectId}
              memory={memory}
              posted={newest}
            />
          </>
        ))}
    </section>
  );
}

function Time({
  value,
  url,
}: {
  value?: string | undefined;
  url?: string | undefined;
}) {
  if (!value) return null;
  const shown = (
    <time dateTime={value} title={new Date(value).toLocaleString()}>
      {relativeTimestamp(Date.parse(value) / 1000)}
    </time>
  );
  return url ? (
    <a
      className={inlineStyles.link}
      href={url}
      target="_blank"
      rel="noreferrer"
    >
      {shown}
    </a>
  ) : (
    shown
  );
}

function Name({ actor }: { actor: TimelineActor }) {
  return actor.url ? (
    <a
      className={`${inlineStyles.link} ${styles.timelineName}`}
      href={actor.url}
      target="_blank"
      rel="noreferrer"
    >
      {actor.login}
    </a>
  ) : (
    <span className={styles.timelineName}>{actor.login}</span>
  );
}

const TimelineEntry = memo(function TimelineEntry({
  item,
  url,
  refreshBody,
}: {
  item: TimelineItem;
  url: string;
  refreshBody(id: string): Promise<void>;
}) {
  const [shown, setShown] = useState(false);
  const refresh = useCallback(
    () => refreshBody(item.id),
    [refreshBody, item.id],
  );
  if (item.kind === "event" || item.kind === "commit") {
    const who = item.kind === "event" ? item.actor : item.author;
    return (
      <li className={styles.timelineEvent}>
        {item.kind === "commit" && (
          <GitCommitIcon size={14} aria-hidden="true" />
        )}
        <span>
          <Name actor={who} />{" "}
          {item.kind === "commit" ? (
            <>
              committed{" "}
              {item.url ? (
                <a
                  className={`${inlineStyles.link} ${styles.timelineOid}`}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {item.oid}
                </a>
              ) : (
                <span className={styles.timelineOid}>{item.oid}</span>
              )}{" "}
              {item.headline}
            </>
          ) : (
            <>
              {item.text}
              {item.label && (
                <>
                  {" "}
                  <Badge>{item.label}</Badge>
                </>
              )}
              {item.link && (
                <>
                  {" "}
                  <a
                    className={inlineStyles.link}
                    href={item.link.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {item.link.label}
                  </a>
                </>
              )}
            </>
          )}{" "}
          <span className={styles.timelineTime}>
            <Time value={item.createdAt} />
          </span>
        </span>
      </li>
    );
  }
  const verb = item.kind === "review" ? verdicts[item.state] : "commented";
  const hasBody = !!item.body.trim();
  if (item.kind === "review" && !hasBody)
    return (
      <li className={styles.timelineEvent}>
        <span>
          <Name actor={item.author} /> {verb}
          {item.state === "COMMENTED" &&
            ` and left ${item.inline} inline comment${item.inline === 1 ? "" : "s"}`}{" "}
          <span className={styles.timelineTime}>
            <Time value={item.createdAt} url={item.url} />
          </span>
        </span>
      </li>
    );
  const hidden = !!item.minimized && !shown;
  return (
    <li className={styles.timelineCard}>
      <div className={styles.timelineHeader}>
        <Avatar
          src={item.author.avatar}
          alt=""
          fallback={item.author.login}
          size="tiny"
        />
        <span>
          <Name actor={item.author} /> {verb}{" "}
          <span className={styles.timelineTime}>
            <Time value={item.createdAt} url={item.url} />
          </span>
        </span>
      </div>
      {item.minimized ? (
        <div className={styles.timelineHidden}>
          <span>
            This {item.kind} was hidden as {item.minimized}.
          </span>
          <Button size="sm" onClick={() => setShown(!shown)}>
            {shown ? "Hide" : "Show"}
          </Button>
        </div>
      ) : null}
      {!hidden && (
        <div className={styles.timelineBody}>
          <GitHubBody
            body={item.body}
            bodyHtml={item.bodyHtml}
            url={item.url ?? url}
            refresh={refresh}
          />
        </div>
      )}
    </li>
  );
});

/** Its own component, so typing redraws only the box. */
function CommentComposer({
  gh,
  url,
  subjectId,
  memory,
  posted,
}: {
  gh: GitHubCli;
  url: string;
  subjectId: string;
  memory: PanelMemory;
  posted(): Promise<void>;
}) {
  const [body, setBody] = useState(() => memory.get(url).comment ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const notify = useToastNotification();
  const alive = useRef(true);
  // Taken before the first await, so a second submit in the same task waits.
  const posting = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function submit() {
    if (posting.current || !body.trim()) return;
    posting.current = true;
    setBusy(true);
    setError(undefined);
    // Out of memory while it goes in, so no other panel on this pull request
    // posts it too. A different draft there is another panel's.
    if ((memory.get(url).comment ?? "") === body) memory.setComment(url, "");
    try {
      await addComment(gh, subjectId, body);
    } catch (failure) {
      // Our own deadline or abort, or a 5xx (how GitHub reports a deadline
      // overrun), says nothing of whether GitHub took it.
      const unanswered =
        ((failure instanceof Error || failure instanceof DOMException) &&
          (failure.name === "TimeoutError" || failure.name === "AbortError")) ||
        (failure instanceof GitHubError &&
          /\bHTTP 5\d\d\b/.test(failure.message));
      // Back for the next panel, unless it may be in already or another
      // panel has started a draft.
      if (!unanswered && !memory.get(url).comment) memory.setComment(url, body);
      if (!alive.current) return;
      setError(
        unanswered
          ? "This comment may have been posted. Check the conversation before trying again."
          : readable(failure).message,
      );
      // Busy until the conversation shows whether it went in.
      await posted().catch(() => {});
      posting.current = false;
      if (alive.current) setBusy(false);
      return;
    }
    if (!alive.current) return;
    setBody("");
    posting.current = false;
    setBusy(false);
    notify("Comment posted", "success");
    await posted().catch(() => {});
  }
  return (
    <form
      className={styles.composer}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="Add a comment">
        <Textarea
          rows={3}
          value={body}
          disabled={busy}
          onChange={(change) => {
            setBody(change.target.value);
            memory.setComment(url, change.target.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.repeat
            ) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </Field>
      {error && (
        <p role="alert" className={styles.pullActionError}>
          {error}
        </p>
      )}
      <div className={styles.reviewActions}>
        <Button
          variant="prominent"
          type="submit"
          loading={busy}
          disabled={!body.trim()}
          focusableWhenDisabled
        >
          Comment
        </Button>
      </div>
    </form>
  );
}
