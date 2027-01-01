import { useLingui } from "@lingui/react/macro";
import "../styles/search-field.css";
import { Field } from "./Field";
import { InputGroup } from "./InputGroup";
import { Input } from "@base-ui/react/input";
import { MagnifyingGlassIcon, XIcon } from "../icons/index";
import { useRef, type ComponentProps, type Ref, type ReactNode } from "react";
import { IconButton } from "./IconButton";
import { bool, node, oneOf, pluginProps, str, valueFn } from "../plugin-props";

export function SearchField({
  value,
  onValueChange,
  label,
  placeholder,
  inputRef,
  variant = "default",
  description,
  error,
  prefix,
  trailing,
  ...inputProps
}: {
  inputRef?: Ref<HTMLElement>;
  variant?: "default" | "capsule" | "compact" | "palette";
  prefix?: ReactNode;
  /** Auxiliary actions after Clear, inside the search frame. */
  trailing?: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  value: string;
  onValueChange: (value: string) => void;
  label?: string;
  placeholder?: string;
} & Omit<
  ComponentProps<typeof Input>,
  "value" | "onValueChange" | "className" | "ref" | "render" | "type" | "prefix"
>) {
  const { t, i18n } = useLingui();
  const fieldLabel = label ?? t`Search`;
  const fieldPlaceholder = placeholder ?? t`Search`;
  const clearLabel = fieldLabel.toLowerCase();
  const localRef = useRef<HTMLElement | null>(null);
  const clear =
    value || variant === "palette" ? (
      <IconButton
        data-search-clear={variant !== "default" ? "" : undefined}
        data-empty={!value ? "" : undefined}
        tabIndex={!value ? -1 : 0}
        aria-hidden={!value || undefined}
        lang={i18n.locale}
        aria-label={t`Clear ${clearLabel}`}
        icon={<XIcon size={16} aria-hidden="true" />}
        size="sm"
        disabled={inputProps.disabled || inputProps.readOnly}
        onClick={() => {
          onValueChange("");
          localRef.current?.focus();
        }}
      />
    ) : null;
  const input = (
    <Input
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      {...inputProps}
      data-buzz-ui=""
      className={variant !== "default" ? undefined : "buzz-input"}
      ref={(node) => {
        localRef.current = node;
        if (typeof inputRef === "function") return inputRef(node);
        if (inputRef) inputRef.current = node;
      }}
      type="search"
      value={value}
      onValueChange={onValueChange}
      placeholder={fieldPlaceholder}
    />
  );
  const icon =
    variant === "palette" ? null : (
      <MagnifyingGlassIcon size={16} aria-hidden="true" />
    );
  return (
    <Field
      // The default label is host copy; a caller-provided label keeps the
      // caller's language.
      label={label ?? <span lang={i18n.locale}>{fieldLabel}</span>}
      labelVisibility="hidden"
      description={description}
      error={error}
    >
      {variant !== "default" ? (
        <div data-buzz-ui="" className="search-field" data-variant={variant}>
          {icon}
          {prefix}
          {input}
          {clear || trailing ? (
            <span className="search-field-actions">
              {clear}
              {trailing}
            </span>
          ) : null}
        </div>
      ) : (
        <InputGroup
          leading={icon}
          trailing={
            <>
              {clear}
              {trailing}
            </>
          }
        >
          {prefix}
          {input}
        </InputGroup>
      )}
    </Field>
  );
}

export const plugin = pluginProps<ComponentProps<typeof SearchField>>()({
  value: str.or(""),
  onValueChange: valueFn.or(() => {}),
  label: str,
  placeholder: str,
  variant: oneOf("default", "capsule", "compact").or("default"),
  description: node,
  error: node,
  disabled: bool.or(false),
  name: str,
  id: str,
});
