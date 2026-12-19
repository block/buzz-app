import { useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import {
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  CanvasHistoryCursor,
  CanvasHistoryPage,
  ChannelCanvas,
} from "../../features/channel-templates/capability";
import {
  LIVE_CANVAS_BYTES,
  LIVE_CANVAS_LIMIT,
} from "../../features/channel-templates/model";
import type { RelayEvent } from "../../features/relay/events";
import type { ProfileQueries } from "../../features/relay/profile-directory";
import { useProfileGeneration } from "../../features/relay/react";
import { selectProfiles } from "../../features/relay/profile-selection";
import { publicKeyLabels } from "../../shared/identity/public-key";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Button } from "../../shared/design-system/ui/Button";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import { Field } from "../../shared/design-system/ui/Field";
import { Radio, RadioGroup } from "../../shared/design-system/ui/RadioGroup";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import { CanvasDiff } from "./CanvasDiff";
import styles from "./ChannelTemplates.module.css";

export function CanvasHistory({
  canvas,
  channelId,
  profiles: queries,
  head,
  busy,
  loaded,
  refreshHead,
  retryHead,
  comparisonRef,
  retryRef,
  onUseRevision,
  initialRequest,
  initialRevision,
  readOnly = false,
}: {
  canvas: ChannelCanvas;
  channelId: string;
  profiles: ProfileQueries;
  head: RelayEvent | undefined;
  busy: boolean;
  /** `head` is loaded and the latest read of it succeeded. */
  loaded: boolean;
  readOnly?: boolean;
  refreshHead(): Promise<void>;
  /** Retries a failed head read from `retryRef`, which keeps focus. */
  retryHead(): void;
  comparisonRef?: Ref<HTMLDivElement>;
  retryRef?: Ref<HTMLButtonElement>;
  initialRequest?: Promise<CanvasHistoryPage> | undefined;
  initialRevision?: string | undefined;
  onUseRevision(revision: RelayEvent, trigger: HTMLButtonElement): void;
}) {
  const { t } = useLingui();
  const [page, setPage] = useState<CanvasHistoryPage>();
  const [selected, setSelected] = useState<RelayEvent>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [full, setFull] = useState(false);
  // Loaded counts stay data; the notice translates at render so a language
  // change never re-runs the loading lifetime below.
  const [loadedCount, setLoadedCount] = useState<number>();
  const [exhausted, setExhausted] = useState(false);
  const generation = useRef(0);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const focusRevision = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (focusRevision.current && page) {
      rows.current
        ?.querySelector<HTMLElement>(
          `[data-revision="${focusRevision.current}"]`,
        )
        ?.focus();
      focusRevision.current = undefined;
    }
  }, [page]);
  const keys = (page?.revisions ?? [])
    .map((event) => event.pubkey)
    .sort()
    .join(":");
  const ids = useMemo(() => [...new Set(keys ? keys.split(":") : [])], [keys]);
  const selection = useMemo(() => selectProfiles(queries, ids), [queries, ids]);
  const profiles = useSyncExternalStore(
    selection.subscribe,
    selection.snapshot,
    selection.snapshot,
  );
  const labels = publicKeyLabels(ids);
  // History stays mounted read-only after the channel is lost. Its loaded
  // authors may be known only from that channel, so a purge while it is
  // read-only must not read them back.
  const purges = useProfileGeneration(queries);
  const writableGeneration = useRef(purges);
  if (!readOnly) writableGeneration.current = purges;
  const profileGeneration = writableGeneration.current;
  useEffect(() => {
    void profileGeneration;
    void queries.ensure(ids, "background").catch(() => {});
  }, [queries, ids, profileGeneration]);
  const load = useCallback(
    async (
      cursor?: CanvasHistoryCursor,
      request?: Promise<CanvasHistoryPage>,
      revision?: string,
    ) => {
      const current = ++generation.current;
      setLoading(true);
      setError("");
      try {
        const result = await (request ?? canvas.history(channelId, cursor));
        if (current !== generation.current) return;
        setPage((previous) => ({
          ...result,
          revisions: cursor
            ? [...(previous?.revisions ?? []), ...result.revisions]
            : result.revisions,
        }));
        if (cursor)
          focusRevision.current =
            result.revisions[0]?.id ??
            rows.current?.querySelector<HTMLElement>('[aria-checked="true"]')
              ?.dataset.revision;
        if (!cursor)
          setSelected(
            (previous) =>
              result.revisions.find(
                (row) => row.id === (revision ?? previous?.id),
              ) ?? result.revisions[0],
          );
        setLoadedCount(result.revisions.length || undefined);
        setExhausted(!result.revisions.length);
      } catch (reason) {
        if (current === generation.current) setError(String(reason));
      } finally {
        if (current === generation.current) setLoading(false);
      }
    },
    // The translator stays out of the lifetime: a locale change must not
    // replace accumulated pages or reset the selected revision.
    [canvas, channelId],
  );
  // Initialization reads `load` from this ref, so its lifetime depends only
  // on the real channel/revision identity below, never on the translator or
  // a recreated callback. Feedback the loader shows stays translated at
  // render or through a ref at call time, so switching language cannot
  // replay the initial load, replace accumulated pages or reset the
  // selected revision.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    void loadRef.current(undefined, initialRequest, initialRevision);
    return () => {
      generation.current++;
    };
    // This panel is keyed by the owning channel/session and mounted lazily,
    // so only a real revision identity re-initializes, never a locale change.
  }, [initialRequest, initialRevision]);
  // A head read that has failed stays failed through its retry, so Retry
  // keeps its place and focus until a read lands.
  const [headFailed, setHeadFailed] = useState(false);
  if (loaded ? headFailed : !busy && !headFailed) setHeadFailed(!loaded);
  const headContent = head?.content ?? "";
  const fullContent = (note?: string) => (
    <>
      {note && <p>{note}</p>}
      <Textarea
        aria-label={t`Revision Markdown`}
        variant="code"
        rows={10}
        readOnly
        value={selected?.content ?? ""}
      />
    </>
  );
  const tooLarge =
    selected &&
    new TextEncoder().encode(selected.content).length > LIVE_CANVAS_BYTES;
  return (
    <div className={styles.stack}>
      <div className={styles.actions}>
        <Button
          ref={refreshButton}
          loading={loading || busy}
          onClick={() => {
            void refreshHead();
            void load();
          }}
        >
          {t`Refresh history`}
        </Button>
        <span role="status">
          {loading
            ? t`Loading history…`
            : loadedCount
              ? t`${plural(loadedCount, { one: "# revision loaded", other: "# revisions loaded" })}`
              : exhausted
                ? t`No more revisions.`
                : ""}
        </span>
      </div>
      {page && !page.revisions.length && <p>{t`No saved revisions.`}</p>}
      {page && page.revisions.length > 0 && (
        <>
          <div ref={rows} className={styles.choices}>
            <Field label={t`Saved revisions`}>
              <RadioGroup
                value={selected?.id ?? ""}
                disabled={busy}
                onValueChange={(id) =>
                  setSelected(page.revisions.find((row) => row.id === id))
                }
              >
                {page.revisions.map((event) => {
                  const authorName =
                    profiles.get(event.pubkey)?.name ??
                    labels.get(event.pubkey);
                  const revisionId = event.id.slice(0, 8);
                  return (
                    <Radio
                      key={event.id}
                      value={event.id}
                      data-revision={event.id}
                      label={
                        <>
                          <time
                            dateTime={new Date(
                              event.created_at * 1000,
                            ).toISOString()}
                          >
                            {new Date(event.created_at * 1000).toLocaleString()}
                          </time>
                          {event.id === head?.id ? t` · Current` : ""}
                        </>
                      }
                      description={t`${authorName} · ${revisionId}`}
                    />
                  );
                })}
              </RadioGroup>
            </Field>
          </div>
          {page.next && (
            <Button
              disabled={busy}
              loading={loading}
              onClick={() => void load(page.next)}
            >
              {t`Load older`}
            </Button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {selected && (
        <>
          <Checkbox
            label={t`Show full content`}
            checked={full}
            onCheckedChange={setFull}
          />
          <div ref={comparisonRef} tabIndex={-1}>
            {!loaded ? (
              <LoadingRegion
                pending={busy}
                label={t`Reading the current Canvas…`}
                feedback={
                  headFailed ? (
                    <div className={styles.actions}>
                      <p role="alert">
                        {t`The current Canvas could not be read, so this version cannot be compared with it.`}
                      </p>
                      <Button ref={retryRef} loading={busy} onClick={retryHead}>
                        {t`Retry`}
                      </Button>
                    </div>
                  ) : undefined
                }
              >
                {fullContent()}
              </LoadingRegion>
            ) : full ? (
              fullContent()
            ) : selected.id === head?.id || selected.content === headContent ? (
              <p>{t`Same as current version.`}</p>
            ) : (
              <CanvasDiff
                current={headContent}
                revision={selected.content}
                fallback={fullContent}
              />
            )}
          </div>
          {!selected.content && <p>{t`This version is empty.`}</p>}
          {tooLarge && (
            <p>
              {t`This version exceeds the ${LIVE_CANVAS_LIMIT} Canvas limit and cannot be restored here.`}
            </p>
          )}
          <div className={styles.actions}>
            <Button
              variant="prominent"
              disabled={
                readOnly ||
                !loaded ||
                busy ||
                loading ||
                !canvas.available ||
                selected.id === head?.id ||
                !!tooLarge
              }
              onClick={(event) => onUseRevision(selected, event.currentTarget)}
            >
              {t`Restore this version`}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
