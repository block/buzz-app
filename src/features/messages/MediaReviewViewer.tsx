import { MessageLoading } from "./MessageLoading";
import { workflowLabel } from "../relay/workflow-attribution";
import { useReviewSidebarMotion } from "./use-review-sidebar-motion";
import { readReviewOrigin } from "./use-review-entrance";
import { VideoPlayer, videoTime } from "./VideoPlayer";
import { useMediaElementSource } from "./use-media-element-source";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Button } from "../../shared/design-system/ui/Button";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  memo,
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  SidebarIcon,
  CaretLeftIcon,
  CaretRightIcon,
} from "../../shared/design-system/icons/index";
import type { ConversationExtensions } from "../conversation/contracts";
import type { Attachment, ChannelMessage } from "../relay/contracts";
import { safeMessageUrl } from "../relay/message-content";
import type { RelaySession } from "../relay/session";
import type { ThreadView } from "../relay/threads";
import { openingFrame } from "../relay/media";
import { compareMessages } from "../relay/message-order";
import { useHeaderChannel } from "../relay/listed-channel";
import { conversationKindOf } from "../conversation/conversation-kind";
import { useRowProfiles } from "../relay/react";
import { MessageComposer } from "./MessageComposer";
import { ImageReviewStage } from "./ImageReviewStage";
import { ComposerDefaultScope } from "./reply-hold";
import {
  ThreadBody,
  useThreadReplyBox,
  type MediaBranch,
  type MediaReplyBox,
  type ThreadPanelProps,
} from "./ThreadPanel";
import { useMessageSelectionCopy } from "./selection-copy";

import { mediaTimeTargets, parseMediaTimeReply } from "./media-timecode";
import { VideoReviewReactions } from "./VideoReviewReactions";
import styles from "./Messages.module.css";
import { MediaReviewFrame } from "./MediaReviewFrame";
import { ComposerScopeProvider } from "./composer-overlay";
import { avatarMedia } from "../../shared/avatar-source";
import { LinkThreadTabContext } from "../conversation/LinkLabelContext";

type MediaReviewViewerProps = {
  attachment: Attachment;
  initialAttachments?: readonly Attachment[] | undefined;
  extensions?: ConversationExtensions | undefined;
  session: RelaySession;
  scope: string;
  channelId: string;
  channelName: string;
  messageId: string;
  branch?: MediaBranch | undefined;
  /** Set when a thread opened this, whose reply box the comment box matches. */
  replyBox?: MediaReplyBox | undefined;
  initialTime: number;
  hasComments?: boolean;
  restoreFocus?: RefObject<HTMLElement | null>;
  onOpenLink: ThreadPanelProps["onOpenLink"];
  canOpenLink?: ThreadPanelProps["canOpenLink"];
  soloConversation?: boolean | undefined;
  conversationKind?: ThreadPanelProps["conversationKind"];
  close(): void;
};

export function MediaReviewViewer(props: MediaReviewViewerProps) {
  const { session, channelId, messageId, branch } = props;
  useMessageSelectionCopy();
  // Panel cards can open the viewer outside a Conversation provider.
  const listedKind = useHeaderChannel(session.channels, channelId, (channel) =>
    conversationKindOf(channel?.channelType),
  );
  const conversationKind = props.conversationKind ?? listedKind;
  const soloConversation =
    props.soloConversation || conversationKind === "solo";
  const latestOwn = useThreadReplyBox({ session, channelId, soloConversation });
  const [{ origin, readingAnchor }] = useState(() => {
    const opener =
      props.restoreFocus?.current ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    return {
      origin: readReviewOrigin(opener),
      readingAnchor: firstVisibleMessageId(opener),
    };
  });
  const [active, setActive] = useState(() => ({
    attachment: props.attachment,
    initialTime: props.initialTime,
    request: 0,
  }));
  const [view, setView] = useState<ThreadView>();
  const [threadError, setThreadError] = useState<string>();
  useEffect(() => {
    try {
      const owned = session.thread(
        channelId,
        branch?.subthreadId ?? messageId,
        {
          exact: true,
          reading: true,
          latestOwn,
          ...(branch && { subthread: true }),
        },
      );
      setThreadError(undefined);
      setView(owned);
      void owned.refresh(
        branch
          ? { messageId, sourceThreadId: branch.sourceThreadId }
          : undefined,
      );
      return () => owned.dispose();
    } catch (error) {
      setThreadError(String(error));
    }
  }, [session, channelId, messageId, branch, latestOwn]);
  const selectAttachment = useCallback(
    (attachment: Attachment, initialTime: number) =>
      setActive((current) => ({
        attachment,
        initialTime,
        request: current.request + 1,
      })),
    [],
  );
  const activeProps = {
    ...props,
    soloConversation,
    conversationKind,
    origin,
    readingAnchor,
    attachment: active.attachment,
    initialTime: active.initialTime,
    selectionRequest: active.request,
    selectAttachment,
  };
  // The review's comment box is its own view's composer, not the page's.
  return (
    <ComposerScopeProvider local>
      <ComposerDefaultScope
        value={
          conversationKind === "dm"
            ? undefined
            : props.replyBox?.composerDefault
        }
      >
        <ResolvedReview
          {...activeProps}
          view={view}
          threadError={threadError}
        />
      </ComposerDefaultScope>
    </ComposerScopeProvider>
  );
}

/** The reader's place in the conversation the review opens over. */
function firstVisibleMessageId(opener: HTMLElement | null) {
  const scroller = opener?.closest<HTMLElement>("[data-message-scroller]");
  if (!scroller) return undefined;
  const top = scroller.getBoundingClientRect().top;
  return [...scroller.querySelectorAll<HTMLElement>("[data-message-id]")].find(
    (row) => row.getBoundingClientRect().bottom > top,
  )?.dataset.messageId;
}

type ActiveReviewProps = MediaReviewViewerProps & {
  origin: ReturnType<typeof readReviewOrigin>;
  readingAnchor: string | undefined;
  selectionRequest: number;
  selectAttachment(attachment: Attachment, initialTime: number): void;
};

const noThreadSubscription = () => () => {};
const noThreadSnapshot = () => undefined;
function ResolvedReview({
  view,
  threadError,
  ...props
}: ActiveReviewProps & {
  view: ThreadView | undefined;
  threadError: string | undefined;
}) {
  const snapshot = useSyncExternalStore(
    view?.subscribe ?? noThreadSubscription,
    view?.snapshot ?? noThreadSnapshot,
    view?.snapshot ?? noThreadSnapshot,
  );
  // The first page may not prove a deep reply belongs to this branch.
  // Recheck the exact target once with the ancestry the gallery loads.
  const [checking, setChecking] = useState<ThreadView>();
  const needsParents =
    !!props.branch &&
    snapshot?.status === "ready" &&
    snapshot.targetStatus === "unavailable" &&
    snapshot.canLoadMore;
  useEffect(() => {
    if (!view || snapshot?.status !== "ready" || !snapshot.canLoadMore) return;
    if (!needsParents) {
      void view.loadMore();
      return;
    }
    setChecking(view);
    void view
      .loadMore(() => 0)
      .then(async () => {
        const page = view.snapshot();
        if (
          page.status === "ready" &&
          page.targetStatus === "unavailable" &&
          page.root
        )
          await view.retarget(props.messageId, new AbortController().signal);
        setChecking((current) => (current === view ? undefined : current));
      });
  }, [
    view,
    snapshot?.status,
    snapshot?.canLoadMore,
    needsParents,
    props.messageId,
  ]);
  const knownRows = [
    snapshot?.root,
    snapshot?.target,
    ...(snapshot?.replies ?? []),
  ].filter((row): row is ChannelMessage => !!row);
  const attachmentAvailable = knownRows.some((row) =>
    row.attachments.some((item) => item.url === props.attachment.url),
  );
  const resolved = snapshot?.status === "ready" && !snapshot.error;
  const invalidated =
    snapshot?.targetStatus === "unavailable" ||
    (resolved && (!snapshot.root || !attachmentAvailable)) ||
    (!!snapshot?.error &&
      (snapshot.status === "idle" || (snapshot.limited && !knownRows.length)));
  const authoritative =
    resolved &&
    !!snapshot.root &&
    attachmentAvailable &&
    snapshot.targetStatus === "ready";
  // A retry clears the thread's error before it has fresh evidence. Keep an
  // invalidated viewer closed to its opener's stale media until re-admitted.
  const [blockedView, setBlockedView] = useState<ThreadView>();
  if (view && invalidated && blockedView !== view) setBlockedView(view);
  else if (authoritative && blockedView === view) setBlockedView(undefined);
  const galleryAttachments = attachmentAvailable
    ? knownRows.flatMap((row) => row.attachments)
    : props.initialAttachments;
  const pendingProps = { ...props, galleryAttachments };
  if (threadError) return <ReviewShell {...pendingProps} error={threadError} />;
  if (!view || !snapshot) return <ReviewShell {...pendingProps} loading />;
  if (needsParents || checking === view)
    return <ReviewShell {...props} unavailable loading />;
  if (invalidated || (blockedView === view && !authoritative))
    return (
      <ReviewShell
        {...props}
        error={
          snapshot.error ??
          (snapshot.root
            ? "Attachment unavailable."
            : "Original message unavailable.")
        }
        unavailable
        retry={view.refresh}
      />
    );
  // Keep an admitted reader and its draft through paging and quiet repairs.
  // Unavailable media and lost access have already been handled above.
  const keepReader =
    (snapshot.readKind === "older" || snapshot.recovering) &&
    snapshot.root &&
    snapshot.targetStatus === "ready" &&
    attachmentAvailable;
  if (snapshot.error && !keepReader)
    return (
      <ReviewShell
        {...pendingProps}
        error={snapshot.error}
        retry={view.refresh}
      />
    );
  if (
    (snapshot.status === "loading" && !keepReader) ||
    snapshot.status === "idle"
  )
    return <ReviewShell {...pendingProps} loading />;
  if (!snapshot.root)
    return (
      <ReviewShell
        {...props}
        error="Original message unavailable."
        unavailable
        retry={view.refresh}
      />
    );
  const seen = new Set<string>();
  const replies = [snapshot.target, ...snapshot.replies]
    .filter((row): row is NonNullable<typeof row> => {
      if (!row || row.id === snapshot.root?.id || seen.has(row.id))
        return false;
      seen.add(row.id);
      return true;
    })
    .sort(compareMessages);
  const threadRows = [snapshot.root, ...replies];
  return (
    <ReviewShell
      {...props}
      view={view}
      rootId={snapshot.root.id}
      sourceRootId={props.branch ? snapshot.root.threadRootId : undefined}
      editMessages={threadRows}
      replies={replies}
      timecodesSeekable={props.attachment.kind === "video"}
    />
  );
}

function ReviewShell({
  attachment,
  galleryAttachments = [],
  extensions,
  session,
  scope,
  channelId,
  channelName,
  initialTime,
  hasComments = false,
  origin,
  readingAnchor,
  close,
  onOpenLink,
  rootId,
  sourceRootId,
  replies = [],
  editMessages = [],
  view,
  messageId,
  branch,
  canOpenLink,
  soloConversation,
  conversationKind,
  timecodesSeekable = false,
  loading = false,
  unavailable = false,
  error,
  retry,
  restoreFocus,
  selectAttachment,
  selectionRequest,
}: ActiveReviewProps & {
  galleryAttachments?: readonly Attachment[] | undefined;
  rootId?: string;
  sourceRootId?: string | undefined;
  editMessages?: readonly ChannelMessage[];
  replies?: ReturnType<ThreadView["snapshot"]>["replies"];
  view?: ThreadView;
  timecodesSeekable?: boolean;
  loading?: boolean;
  unavailable?: boolean;
  error?: string;
  retry?: () => void | Promise<void>;
}) {
  const source = session.media(attachment.url, undefined, channelId);
  // Listener unavailability is not a playback error the selection resets.
  const sourceUnavailable = useMediaElementSource(
    attachment.kind === "video" ? source : undefined,
  ).unavailable;
  const frame = useRef<HTMLElement>(null);
  const retryThread = () => {
    // Refresh removes Retry while loading; keep keyboard input in the viewer.
    frame.current?.focus({ preventScroll: true });
    void retry?.();
  };
  const video = useRef<HTMLVideoElement>(null);
  const [commentsChoice, setCommentsOpen] = useState<boolean>();
  const [selectedImageUrl, setSelectedImageUrl] = useState(attachment.url);
  const hasThread = !soloConversation;
  const commentsOpen =
    hasThread &&
    (commentsChoice ?? (loading ? hasComments : replies.length > 0 || !!error));
  useEffect(() => {
    if (rootId && !loading)
      setCommentsOpen((choice) => choice ?? replies.length > 0);
  }, [rootId, loading, replies.length]);
  const prepareSidebarMotion = useReviewSidebarMotion(frame, commentsOpen);
  const [commentsMotion, setCommentsMotion] = useState(false);
  // A time clicked in the thread changes playback without moving the reader.
  const [threadTarget, setThreadTarget] = useState<{
    id: string;
    request: number;
  }>();
  const revealMessage = (id: string) =>
    setThreadTarget((prior) => ({ id, request: (prior?.request ?? 0) + 1 }));
  const profiles = useRowProfiles(session.profiles, replies);
  const [currentTime, setCurrentTime] = useState(initialTime);
  const [includeTime, setIncludeTime] = useState(true);
  const mediaAttachments = useMemo(() => {
    const seen = new Set<string>();
    return [
      ...galleryAttachments,
      ...editMessages.flatMap((row) => row.attachments),
      attachment,
    ].filter(
      (item) =>
        (item.kind === "image" || item.kind === "video") &&
        !!safeMessageUrl(item.url) &&
        !seen.has(item.url) &&
        !!seen.add(item.url),
    );
  }, [attachment, editMessages, galleryAttachments]);
  const targetFor = useMemo(
    () => mediaTimeTargets(editMessages, rootId),
    [editMessages, rootId],
  );
  const timecodeApplies = useCallback(
    (row: ChannelMessage) =>
      targetFor(row, attachment.url)?.attachment.url === attachment.url,
    [targetFor, attachment.url],
  );
  const markers = timecodesSeekable
    ? replies.flatMap((row) => {
        const parsed = parseMediaTimeReply(row.forward?.note ?? row.content);
        if (!parsed || !timecodeApplies(row)) return [];
        const displayId = row.workflowOwnerId ?? row.authorId;
        const profile = profiles.get(displayId);
        const name = profile?.name ?? displayId.slice(0, 10);
        return [
          {
            id: row.id,
            seconds: parsed.anchor.seconds,
            label: parsed.label,
            text: parsed.content,
            author: row.workflowOwnerId ? workflowLabel(name) : name,
            picture: row.workflowOwnerId
              ? undefined
              : avatarMedia(profile?.picture, session.media),
          },
        ];
      })
    : [];
  const mixedGallery =
    mediaAttachments.length > 1 &&
    mediaAttachments.some((item) => item.kind === "video");
  const displayedAttachment =
    !mixedGallery && attachment.kind === "image"
      ? (mediaAttachments.find((item) => item.url === selectedImageUrl) ??
        attachment)
      : attachment;
  const revealOwner = (url: string) => {
    const ownerOf = (mediaUrl: string) =>
      editMessages.find((row) =>
        row.attachments.some((item) => item.url === mediaUrl),
      );
    const owner = ownerOf(url);
    if (owner && owner.id !== ownerOf(displayedAttachment.url)?.id)
      revealMessage(owner.id);
  };
  const mediaTitle =
    displayedAttachment.name?.trim() ||
    (displayedAttachment.kind === "video" ? "Video" : "Image");
  const mediaIndex = mediaAttachments.findIndex(
    (item) => item.url === attachment.url,
  );
  const navigateMedia = (direction: -1 | 1) => {
    const next = mediaAttachments[mediaIndex + direction];
    if (next) {
      video.current?.pause();
      // The stage may unmount and an end-arrow may become disabled.
      // Keep subsequent keyboard events inside the surviving dialog.
      frame.current?.focus({ preventScroll: true });
      revealOwner(next.url);
      selectAttachment(next, 0);
    }
  };
  const [mediaFailed, setMediaFailed] = useState(false);
  // selectionRequest intentionally re-applies a seek when the same URL/time is selected again.
  useEffect(() => {
    void selectionRequest;
    setMediaFailed(false);
    setSelectedImageUrl(attachment.url);
    const seconds = Math.max(0, initialTime);
    setCurrentTime(seconds);
    const element = video.current;
    if (attachment.kind !== "video" || !element) return;
    const apply = () => {
      if (!video.current) return;
      video.current.currentTime = seconds;
      setCurrentTime(video.current.currentTime);
    };
    if (element.readyState >= HTMLMediaElement.HAVE_METADATA) apply();
    else element.addEventListener("loadedmetadata", apply, { once: true });
    return () => element.removeEventListener("loadedmetadata", apply);
  }, [attachment.url, attachment.kind, initialTime, selectionRequest]);
  // Stable: only refs and a state setter, so playback ticks don't reach the list.
  const seek = useCallback((seconds: number) => {
    if (!video.current) return;
    const duration = video.current.duration;
    video.current.currentTime = Math.max(
      0,
      Math.min(seconds, Number.isFinite(duration) ? duration : seconds),
    );
    setCurrentTime(video.current.currentTime);
    video.current.dispatchEvent(new Event("timeupdate"));
    void video.current.play().catch(() => {});
  }, []);
  const playback = useMemo(
    () =>
      attachment.kind === "video" ? { url: attachment.url, seek } : undefined,
    [attachment.kind, attachment.url, seek],
  );
  const openMedia = useCallback<
    NonNullable<ThreadPanelProps["onOpenMediaReview"]>
  >(
    (_id, item, seconds) => {
      video.current?.pause();
      selectAttachment(item, seconds);
    },
    [selectAttachment],
  );
  const navigated = useRef(false);
  const openLink = useCallback<ThreadPanelProps["onOpenLink"]>(
    (url, origin) => {
      if (!onOpenLink(url, origin)) return false;
      navigated.current = true;
      close();
      return true;
    },
    [onOpenLink, close],
  );
  const hostThread = useContext(LinkThreadTabContext);
  const openThread = useMemo(
    () =>
      hostThread &&
      ((channel: string, id: string, root: string) => {
        if (!hostThread(channel, id, root)) return false;
        navigated.current = true;
        close();
        return true;
      }),
    [hostThread, close],
  );
  const reveal =
    threadTarget?.id ??
    (replies.some((row) => row.id === readingAnchor)
      ? readingAnchor
      : messageId);
  return (
    <MediaReviewFrame
      navigated={navigated}
      title={mediaTitle}
      label={attachment.kind === "video" ? "Video review" : "Image viewer"}
      isVideo={attachment.kind === "video"}
      video={video}
      frame={frame}
      origin={origin}
      canReturnToOrigin={
        selectionRequest === 0 && selectedImageUrl === attachment.url
      }
      commentsOpen={commentsOpen}
      commentsMotion={commentsMotion}
      restoreFocus={restoreFocus}
      close={close}
      navigate={mixedGallery ? navigateMedia : undefined}
      actions={
        <>
          {mixedGallery && (
            <div className={styles.imageReviewSwitcher}>
              <IconButton
                size="compact"
                aria-label="Previous media"
                disabled={mediaIndex <= 0}
                onClick={() => navigateMedia(-1)}
                icon={<CaretLeftIcon size={20} />}
              />
              <span aria-live="polite" aria-atomic="true">
                {mediaIndex + 1} / {mediaAttachments.length}
              </span>
              <IconButton
                size="compact"
                aria-label="Next media"
                disabled={mediaIndex >= mediaAttachments.length - 1}
                onClick={() => navigateMedia(1)}
                icon={<CaretRightIcon size={20} />}
              />
            </div>
          )}
          {hasThread && (
            <IconButton
              size="compact"
              aria-label={commentsOpen ? "Hide thread" : "Show thread"}
              aria-pressed={commentsOpen}
              onClick={(event) => {
                prepareSidebarMotion(event.detail > 0);
                setCommentsMotion(event.detail > 0);
                setCommentsOpen(!commentsOpen);
              }}
              icon={<SidebarIcon size={20} />}
            />
          )}
        </>
      }
      sidebar={
        hasThread && (
          <aside
            data-review-chrome=""
            className={styles.mediaReviewConversation}
            inert={!commentsOpen}
            aria-hidden={!commentsOpen || undefined}
            aria-label="Thread"
            data-reading-surface=""
            data-attachment-drop-zone=""
          >
            <div className={styles.mediaReviewConversationContent}>
              <div className={styles.mediaReviewThreadHeading}>
                <PanelHeader
                  variant="compact"
                  title={<PanelHeaderLabel title="Thread" />}
                />
              </div>
              {rootId && source && view ? (
                <LinkThreadTabContext value={openThread}>
                  <FrameContext
                    value={{
                      playback,
                      video,
                      currentTime,
                      includeTime,
                      setIncludeTime,
                    }}
                  >
                    <ReviewThread
                      key={rootId}
                      view={view}
                      session={session}
                      scope={scope}
                      channelId={channelId}
                      channelName={channelName}
                      extensions={extensions}
                      messageId={reveal ?? messageId}
                      subthreadId={branch?.subthreadId}
                      sourceThreadId={sourceRootId}
                      active={commentsOpen}
                      shown={commentsOpen}
                      revealSelected={!!threadTarget || reveal !== rootId}
                      revealLoaded
                      revealRequest={threadTarget?.request}
                      revealMark={!!threadTarget}
                      revealFocus={false}
                      conversationKind={conversationKind}
                      onOpenLink={openLink}
                      canOpenLink={canOpenLink}
                      onOpenMediaReview={openMedia}
                      playback={playback}
                      Composer={ReviewComposer}
                    />
                  </FrameContext>
                </LinkThreadTabContext>
              ) : !error ? (
                <MessageLoading label="Loading thread…" />
              ) : (
                <p className={styles.empty} role="alert">
                  {error}
                  {retry && !unavailable && (
                    <Button size="sm" type="button" onClick={retryThread}>
                      Retry
                    </Button>
                  )}
                </p>
              )}
            </div>
          </aside>
        )
      }
    >
      {(!source &&
        (attachment.kind === "video" || mediaAttachments.length < 2)) ||
      unavailable ||
      sourceUnavailable ||
      mediaFailed ? (
        <p
          className={styles.mediaReviewUnavailable}
          role={error ? "alert" : "status"}
        >
          {error ?? (loading ? "Loading media…" : "Media unavailable")}
          {retry && unavailable && (
            <Button size="sm" type="button" onClick={retryThread}>
              Retry
            </Button>
          )}
        </p>
      ) : attachment.kind === "video" && source ? (
        <VideoPlayer
          key={source}
          attachmentUrl={attachment.url}
          downloadName={attachment.name ?? ""}
          videoRef={video}
          source={source}
          poster={
            (selectionRequest === 0 ? origin?.poster : undefined) ??
            (attachment.previewUrl
              ? session.media(attachment.previewUrl, undefined, channelId)
              : openingFrame(source)?.poster)
          }
          initialTime={initialTime}
          markers={markers}
          onMarker={(id) => {
            revealMessage(id);
            setCommentsOpen(true);
          }}
          onError={() => setMediaFailed(true)}
          onTime={setCurrentTime}
        >
          {rootId && hasThread && (
            <VideoReviewReactions
              session={session}
              scope={scope}
              channelId={channelId}
              rootId={sourceRootId ?? rootId}
              replyParentId={rootId}
              mediaTargetUrl={attachment.url}
              videoRef={video}
              extensions={extensions}
            />
          )}
        </VideoPlayer>
      ) : (
        <ImageReviewStage
          key={mixedGallery ? attachment.url : "images"}
          attachments={
            mixedGallery
              ? [attachment]
              : mediaAttachments.filter((item) => item.kind === "image")
          }
          selectedUrl={mixedGallery ? attachment.url : selectedImageUrl}
          select={(url) => {
            setSelectedImageUrl(url);
            revealOwner(url);
          }}
          media={(url, size) => session.media(url, size, channelId)}
          onOpenLink={onOpenLink}
        />
      )}
    </MediaReviewFrame>
  );
}

// Playback updates reach the frame controls and composer without re-rendering the reader.
const ReviewThread = memo(ThreadBody);
const FrameContext = createContext<
  | {
      playback: { url: string } | undefined;
      video: RefObject<HTMLVideoElement | null>;
      currentTime: number;
      includeTime: boolean;
      setIncludeTime: (enabled: boolean) => void;
    }
  | undefined
>(undefined);

function ReviewComposer(props: Parameters<typeof MessageComposer>[0]) {
  const frame = useContext(FrameContext);
  return (
    <>
      {frame?.playback && (
        <div className={styles.mediaReviewTimeOption}>
          <span>{videoTime(frame.currentTime)}</span>
          <Checkbox
            label="Comment at current frame"
            checked={frame.includeTime}
            onCheckedChange={frame.setIncludeTime}
          />
        </div>
      )}
      <div
        className={styles.mediaReviewComposer}
        onFocusCapture={() => frame?.video.current?.pause()}
      >
        <MessageComposer
          {...props}
          {...(frame?.playback && frame.includeTime
            ? {
                mediaTimeSeconds: frame.currentTime,
                mediaTargetUrl: frame.playback.url,
              }
            : {})}
          hideMediaTimeIndicator
        />
      </div>
    </>
  );
}
