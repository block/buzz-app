import { useLingui } from "@lingui/react/macro";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import { DiscardChanges } from "../agents/AgentSaveButton";
import { workspaceCanvas, type Workspace } from "./workspace";
import { WorkspaceFields } from "./WorkspaceFields";
import styles from "./WorkspaceSettings.module.css";

/** One settings surface for drafts, chats and projects; callers own loading and saving. */
export function ChatSettingsDialog({
  title,
  finalFocus,
  height = "content",
  close,
  busy = false,
  saveLabel,
  saveDisabled = false,
  saveLoading = false,
  dismissOnOutsideClick = true,
  dirty = false,
  onSave,
  children,
}: {
  title?: string | undefined;
  finalFocus?: ComponentProps<typeof Dialog>["finalFocus"];
  height?: ComponentProps<typeof Dialog>["height"];
  close(): void;
  /** A pending save blocks dismissal and edits. */
  busy?: boolean;
  saveLabel?: string;
  saveDisabled?: boolean;
  saveLoading?: boolean;
  dismissOnOutsideClick?: boolean;
  /** Escape, Close and outside clicks ask before dropping edits; Cancel discards. */
  dirty?: boolean;
  onSave(): void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dialogTitle = title ?? t`Edit chat`;
  const saveButtonLabel = saveLabel ?? t`Save changes`;
  return (
    <Dialog
      open
      finalFocus={finalFocus}
      height={height}
      onOpenChange={(open) => {
        if (open) return;
        if (dirty) setConfirmDiscard(true);
        else close();
      }}
      preventClose={busy}
      dismissOnOutsideClick={dismissOnOutsideClick}
      size="wide"
      title={dialogTitle}
      actions={
        <>
          <Button disabled={busy} onClick={close}>
            {t`Cancel`}
          </Button>
          <Button
            variant="prominent"
            loading={saveLoading}
            disabled={saveDisabled}
            onClick={onSave}
          >
            {saveButtonLabel}
          </Button>
        </>
      }
    >
      <div className={styles.sections} inert={busy}>
        {children}
      </div>
      {confirmDiscard && (
        <DiscardChanges
          description={t`Your settings have unsaved changes.`}
          onKeep={() => setConfirmDiscard(false)}
          onDiscard={close}
        />
      )}
    </Dialog>
  );
}

/** The Canvas ChatInstructions would save; undefined while it's invalid. */
export function instructionsCanvas(
  workspace: Workspace,
  raw: string | undefined,
) {
  try {
    return raw ?? workspaceCanvas(workspace);
  } catch {
    return undefined;
  }
}

/** Structured workspace fields, or the raw Canvas when it can't be parsed. */
export function ChatInstructions({
  workspace,
  onWorkspaceChange,
  raw,
  onRawChange,
  instructionScope = "chat",
}: {
  workspace: Workspace;
  onWorkspaceChange(value: Workspace): void;
  raw: string | undefined;
  onRawChange(value: string): void;
  instructionScope?: "chat" | "workspace";
}) {
  const { t } = useLingui();
  return raw === undefined ? (
    <WorkspaceFields
      value={workspace}
      onChange={onWorkspaceChange}
      instructionRows={10}
      instructionScope={instructionScope}
    />
  ) : (
    <Field
      label={t`Instructions`}
      description={t`These instructions have custom workspace setup. Edit them directly to keep it.`}
    >
      <Textarea
        rows={12}
        value={raw}
        onChange={(event) => onRawChange(event.target.value)}
      />
    </Field>
  );
}
