import type { ReactNode, Ref } from "react";
import type { MarkdownImageOptions } from "../markdown/image-options";

// Keep the published types separate so plugin builds don't load host editor dependencies.
export type DocumentEditorSelection = {
  start: number;
  end: number;
  source: boolean;
};
export type DocumentEditorHandle = {
  focusEnd(): void;
  selection(): DocumentEditorSelection | undefined;
  focusSelection(
    selection: DocumentEditorSelection,
    options?: FocusOptions,
  ): void;
};

export type DocumentEditorProps = {
  ref?: Ref<DocumentEditorHandle>;
  value: string;
  editing: boolean;
  /** Enables inline previews for image Markdown in formatted editing. */
  images?: MarkdownImageOptions | undefined;
  children?: ReactNode;
  onChange(value: string): void;
  disabled?: boolean;
  variant?: "field";
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: boolean;
  destinations?: readonly { label: string; href: string }[];
  label?: string;
  placeholder?: string;
  maxLength: number;
  allowOversizedDraft?: boolean;
  linkOpen?: boolean;
  onLinkOpenChange?(open: boolean): void;
  onSave?(): void;
  toolbarTarget?: HTMLElement | null;
  toolbarAction?: ReactNode;
  tabFocus?: boolean;
  source?: boolean;
  onSourceChange?(source: boolean): void;
};
