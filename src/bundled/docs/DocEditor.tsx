import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { DOCUMENT_DRAFT_LENGTH } from "../../features/markdown/document-profile";
import {
  DocumentEditor,
  type HostDocumentEditorProps,
} from "../../features/messages/DocumentEditor";
import {
  PanelHeading,
  usePanelHeading,
} from "../../features/panels/PanelHeading";
import { ARTIFACT_SAVE_LIMIT_ERROR } from "../../features/relay/artifact-event-limits";
import type { DocumentEditorHandle } from "../../plugins/author";
import {
  WarningCircleIcon,
  XCircleIcon,
} from "../../shared/design-system/icons";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Meter } from "../../shared/design-system/ui/Meter";
import {
  PopoverDescription,
  PopoverPopup,
  PopoverRoot,
  PopoverTitle,
  PopoverTrigger,
} from "../../shared/design-system/ui/Popover";
import { DocImageNotice } from "./doc-images";
import readerStyles from "./DocsPage.module.css";
import { MAX_DOC_BYTES } from "./model";
import styles from "./WorkingDocs.module.css";

export const AUTO_SAVE_IDLE_MS = 1500;
const DOC_SIZE_WARNING_BYTES = Math.ceil(MAX_DOC_BYTES * 0.9);

export type DocEditorHandle = DocumentEditorHandle;

function DocSizeNotice({
  bytes,
  overSizeLimit,
  sizePaused,
  sizeSaveError,
  atSizeLimit,
}: {
  bytes: number;
  overSizeLimit: boolean;
  sizePaused: boolean;
  sizeSaveError: boolean;
  atSizeLimit: boolean;
}) {
  const label = sizePaused
    ? "Save paused"
    : atSizeLimit
      ? "At size limit"
      : "Near size limit";
  const Icon = sizePaused ? XCircleIcon : WarningCircleIcon;
  const usageText = `${Math.floor((bytes / MAX_DOC_BYTES) * 100)}% used`;
  return (
    <PopoverRoot>
      <PopoverTrigger
        render={
          <Button
            variant="plain"
            size="text"
            aria-label={label}
            aria-description={sizePaused ? undefined : usageText}
            title={sizePaused ? label : `${label} · ${usageText}`}
          >
            <Badge tone={sizePaused ? "danger" : "warning"}>
              <span className="inline-flex items-center gap-1">
                {!sizePaused && (
                  <span aria-hidden="true">
                    <Meter
                      label="Doc size"
                      value={bytes}
                      max={MAX_DOC_BYTES}
                      valueText={usageText}
                      compact
                    />
                  </span>
                )}
                <Icon size={14} aria-hidden="true" />
                {sizePaused && label}
              </span>
            </Badge>
          </Button>
        }
      />
      <PopoverPopup align="end" size="compact">
        <PopoverTitle>
          {sizePaused
            ? "Autosave paused"
            : atSizeLimit
              ? "This doc is at its size limit"
              : "This doc is nearly at its size limit."}
        </PopoverTitle>
        {!sizePaused && (
          <div className="mt-2 mb-3">
            <Meter
              label="Doc size"
              value={bytes}
              max={MAX_DOC_BYTES}
              valueText={usageText}
            />
          </div>
        )}
        <PopoverDescription>
          {sizePaused ? (
            <>
              {overSizeLimit
                ? "This doc exceeds the 256 KiB save limit."
                : "This save exceeds your community’s size limit."}{" "}
              {sizeSaveError
                ? "Shorten this doc or split it into multiple docs, then choose Retry save."
                : "Shorten this doc or split it into multiple docs to resume autosave."}{" "}
              Unsaved edits will be lost if you reload or quit Buzz.
            </>
          ) : atSizeLimit ? (
            "Autosave still works at 256 KiB. Consider splitting this into multiple docs before adding more."
          ) : (
            <span className="block text-caption">
              Consider splitting this into multiple docs as you approach 256
              KiB.
            </span>
          )}
        </PopoverDescription>
      </PopoverPopup>
    </PopoverRoot>
  );
}

export function DocEditor({
  editorRef,
  label,
  title,
  markdown,
  markdownBytes,
  onMarkdownChange,
  source,
  onSourceChange,
  editing,
  canEdit = true,
  disabled = false,
  active = true,
  unavailable = false,
  dirty,
  saveError,
  autoSave,
  onAutoSave,
  onSave,
  linkOpen,
  linkVisit = false,
  onLinkOpenChange,
  onComposingChange,
  headerActionsTarget,
  heading,
  byline,
  actions,
  alerts,
  showBody = true,
  images,
  imageNotice,
  children,
}: {
  editorRef: RefObject<DocEditorHandle | null>;
  label: string;
  title: string;
  markdown: string;
  markdownBytes: number;
  onMarkdownChange(value: string): void;
  source: boolean;
  onSourceChange(source: boolean): void;
  editing: boolean;
  canEdit?: boolean;
  disabled?: boolean;
  active?: boolean;
  unavailable?: boolean;
  dirty: boolean;
  saveError: string;
  autoSave: boolean;
  onAutoSave(): void;
  onSave(): void;
  linkOpen: boolean;
  linkVisit?: boolean;
  onLinkOpenChange(open: boolean): void;
  onComposingChange?: (composing: boolean) => void;
  headerActionsTarget?: HTMLElement | null | undefined;
  heading: ReactNode;
  byline?: ReactNode;
  actions: ReactNode;
  alerts?: ReactNode;
  showBody?: boolean;
  images: HostDocumentEditorProps["images"];
  imageNotice?: ComponentProps<typeof DocImageNotice> | undefined;
  children?: ReactNode;
}) {
  const panelHeading = usePanelHeading();
  const [composing, setComposing] = useState(false);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const body = useRef<HTMLDivElement>(null);
  const blankPress = useRef(false);
  const onAutoSaveRef = useRef(onAutoSave);
  onAutoSaveRef.current = onAutoSave;
  const overSizeLimit = markdownBytes > MAX_DOC_BYTES;
  const sizeSaveError = saveError === ARTIFACT_SAVE_LIMIT_ERROR;
  const sizePaused = (overSizeLimit && dirty) || sizeSaveError;
  const atSizeLimit = markdownBytes === MAX_DOC_BYTES;
  const showSizeNotice =
    active &&
    !unavailable &&
    (sizePaused ||
      (editing &&
        canEdit &&
        showBody &&
        markdownBytes >= DOC_SIZE_WARNING_BYTES));

  useEffect(() => {
    if (!dirty) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);

  useEffect(() => {
    if (!autoSave || overSizeLimit || saveError || composing || linkOpen)
      return;
    // Reset the idle timer whenever the title or body changes.
    void title;
    void markdown;
    const timer = window.setTimeout(
      () => onAutoSaveRef.current(),
      AUTO_SAVE_IDLE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [
    autoSave,
    overSizeLimit,
    saveError,
    composing,
    linkOpen,
    title,
    markdown,
  ]);

  const sizeNotice = showSizeNotice && (
    <DocSizeNotice
      bytes={markdownBytes}
      overSizeLimit={overSizeLimit}
      sizePaused={sizePaused}
      sizeSaveError={sizeSaveError}
      atSizeLimit={atSizeLimit}
    />
  );

  const headingWithNotice =
    headerActionsTarget === undefined ? (
      <div className={styles.docHeading}>
        <div className={styles.docHeadingTitle}>{heading}</div>
        {sizeNotice}
      </div>
    ) : (
      heading
    );

  return (
    <article className={styles.documentPane} aria-label={label}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: blank-space clicks extend the existing textbox hit area; keyboard users reach that textbox with Tab. */}
      <section
        className={readerStyles.document}
        data-heading-in-panel={!!panelHeading || undefined}
        aria-label="Doc contents"
        onCompositionStart={() => {
          setComposing(true);
          onComposingChange?.(true);
        }}
        onCompositionEnd={() => {
          setComposing(false);
          onComposingChange?.(false);
        }}
        onPointerDown={(event) => {
          blankPress.current = event.target === event.currentTarget;
        }}
        onClick={(event) => {
          const startedOnBlank = blankPress.current;
          blankPress.current = false;
          if (
            !startedOnBlank ||
            !editing ||
            !canEdit ||
            disabled ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey ||
            event.target !== event.currentTarget ||
            !body.current ||
            event.clientY < body.current.getBoundingClientRect().bottom
          )
            return;
          editorRef.current?.focusEnd();
        }}
      >
        {panelHeading ? (
          <PanelHeading withLabel>{headingWithNotice}</PanelHeading>
        ) : (
          headingWithNotice
        )}
        <span className="sr-only" aria-live="polite">
          {showSizeNotice &&
            (sizePaused
              ? "Autosave paused. Open Save paused for details."
              : atSizeLimit
                ? "This doc is at its size limit. Autosave still works."
                : "This doc is near its size limit. Autosave still works.")}
        </span>
        {headerActionsTarget && sizeNotice
          ? createPortal(sizeNotice, headerActionsTarget)
          : null}
        {byline}
        <div className={styles.actions}>{actions}</div>
        {saveError &&
          !unavailable &&
          !sizeSaveError &&
          !(overSizeLimit && dirty) && (
            <p role="alert">
              Auto-save is paused. Your draft is kept. {saveError}
            </p>
          )}
        {alerts}
        {showBody && (
          <div
            ref={body}
            className={source && editing ? styles.sourceBody : styles.stack}
          >
            {imageNotice && !(source && editing) && (
              <DocImageNotice {...imageNotice} />
            )}
            <DocumentEditor
              ref={editorRef}
              maxLength={DOCUMENT_DRAFT_LENGTH}
              allowOversizedDraft
              label="Doc body"
              placeholder="Write your doc…"
              images={images}
              source={source}
              onSourceChange={onSourceChange}
              toolbarTarget={toolbarTarget}
              value={markdown}
              editing={editing}
              onChange={onMarkdownChange}
              disabled={disabled}
              linkOpen={linkOpen}
              linkVisit={linkVisit}
              onLinkOpenChange={onLinkOpenChange}
              onSave={onSave}
            >
              {children}
            </DocumentEditor>
          </div>
        )}
      </section>
      <div ref={setToolbarTarget} className={styles.editorDock} />
    </article>
  );
}
