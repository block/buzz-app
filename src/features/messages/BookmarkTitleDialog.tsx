import { useId, useRef, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { THREAD_BOOKMARK_TEXT_LIMIT } from "../relay/thread-bookmarks";

/** Names a bookmark: when bookmarking a thread, and when renaming one. */
export function BookmarkTitleDialog({
  heading,
  submitLabel,
  initialTitle,
  save,
  saved,
  close,
  fallbackError,
}: {
  heading: string;
  submitLabel: string;
  initialTitle: string;
  save(title: string): Promise<void>;
  /** After the save, before the dialog closes. */
  saved?: (() => void) | undefined;
  close(): void;
  fallbackError: string;
}) {
  const formId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(initialTitle);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = () => {
    const name = title.trim();
    if (!name || saving) return;
    setSaving(true);
    setError("");
    save(name).then(
      () => {
        close();
        saved?.();
      },
      (cause: unknown) => {
        setSaving(false);
        setError(cause instanceof Error ? cause.message : fallbackError);
      },
    );
  };
  return (
    <Dialog
      size="compact"
      open
      dismissOnOutsideClick={false}
      preventClose={saving}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={heading}
      initialFocus={input}
      actions={
        <>
          <Button onClick={close} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="prominent"
            type="submit"
            form={formId}
            disabled={saving || !title.trim()}
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }}
      >
        <Field label="Title" error={error || undefined}>
          <Input
            ref={input}
            value={title}
            onValueChange={(value) => {
              setTitle(value);
              setError("");
            }}
            maxLength={THREAD_BOOKMARK_TEXT_LIMIT}
            disabled={saving}
            autoComplete="off"
          />
        </Field>
      </form>
    </Dialog>
  );
}
