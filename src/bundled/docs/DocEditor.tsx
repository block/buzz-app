import { useMemo } from "react";
import type {
  DocumentEditorHandle,
  DocumentEditorProps,
} from "../../plugins/author";
import type { RelaySession } from "../../features/relay/session";
import { MAX_DOC_BYTES } from "./model";
import { useDocsUi } from "./ui";

export type DocEditorHandle = DocumentEditorHandle;
export function DocEditor({
  session,
  ...props
}: Omit<DocumentEditorProps, "maxLength" | "images"> & {
  session: RelaySession;
}) {
  const Editor = useDocsUi().conversation.DocumentEditor;
  const images = useMemo(() => ({ session }), [session]);
  return (
    <Editor
      {...props}
      maxLength={MAX_DOC_BYTES}
      images={images}
      label="Doc body"
      placeholder="Write your doc…"
    />
  );
}
