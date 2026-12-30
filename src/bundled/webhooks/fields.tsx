import { Field } from "../../shared/design-system/ui/Field";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import styles from "./Webhooks.module.css";

export const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

export function ErrorText({
  children,
}: {
  children: string | false | undefined;
}) {
  return (
    children && (
      <p role="alert" className={styles.error}>
        {children}
      </p>
    )
  );
}

export function choices(options: readonly (readonly [string, string])[]) {
  return [
    {
      label: "",
      options: options.map(([value, label]) => ({ value, label })),
    },
  ];
}

export function CodeField({
  label,
  description,
  value,
  disabled = false,
  rows = 2,
  onChange,
}: {
  label: string;
  description?: string | undefined;
  value: string;
  disabled?: boolean;
  rows?: number;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} description={description}>
      <Textarea
        variant="code"
        rows={rows}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
