import {
  GitBranchIcon,
  GitCommitIcon,
} from "../shared/design-system/icons/index";
import { useState } from "react";
import { Button } from "../shared/design-system/ui/Button";
import { Tooltip } from "../shared/design-system/ui/Tooltip";

function shortened(value: string, length: number) {
  return value.length > length * 2 + 1
    ? `${value.slice(0, length)}…${value.slice(-length)}`
    : value;
}

function sourceLabel(source: string) {
  if (!source.includes(" · ") && URL.canParse(source)) {
    const url = new URL(source);
    if (url.protocol === "https:" || url.protocol === "http:") return url.host;
  }
  return shortened(source, 14);
}

function CheckoutValue({ value, label }: { value: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      content={value}
      open={open}
      onOpenChange={setOpen}
      closeOnClick={false}
    >
      <Button
        variant="plain"
        style={{ cursor: "default" }}
        size="inline"
        aria-label={value}
        onClick={() => setOpen(true)}
      >
        <span className="whitespace-normal wrap-anywhere">{label}</span>
      </Button>
    </Tooltip>
  );
}

export function checkoutDescription(
  summary:
    | {
        repository: string;
        commit: string;
        plugins: readonly { name: string; id: string }[];
      }
    | {
        id: string;
        source: string;
        release?: { label: string; value: string } | undefined;
      }
    | undefined,
  description?: string,
) {
  if (!summary) return description;
  if ("repository" in summary) {
    const { repository, commit, plugins } = summary;
    return (
      <span className="grid min-w-0 gap-3">
        {description}
        <span className="grid min-w-0 gap-2 rounded-[var(--radius-row)] bg-surface-inset px-3 py-3 text-body-sm">
          {plugins.map(({ name, id }) => (
            <span
              key={id}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 wrap-anywhere"
            >
              <strong className="text-primary">{name}</strong>
              <span className="text-caption text-metadata">
                Plugin ID <code>{id}</code>
              </span>
            </span>
          ))}
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-secondary">
              <GitBranchIcon size={18} aria-hidden="true" />
              <CheckoutValue
                value={repository}
                label={repository.replace(/^https:\/\//, "")}
              />
            </span>
            <span className="flex items-center gap-1 text-metadata">
              <GitCommitIcon size={16} aria-hidden="true" />
              <CheckoutValue value={commit} label={commit.slice(0, 8)} />
            </span>
          </span>
        </span>
      </span>
    );
  }
  const { id, source, release } = summary;
  return (
    <span className="grid min-w-0 gap-2">
      <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-metadata wrap-anywhere">
        <span>
          Plugin ID <code className="text-secondary">{id}</code>
        </span>
        <span>
          Source{" "}
          <CheckoutValue
            key={source}
            value={source}
            label={sourceLabel(source)}
          />
        </span>
        {release && (
          <span>
            {release.label}{" "}
            <CheckoutValue
              key={release.value}
              value={release.value}
              label={shortened(release.value, 8)}
            />
          </span>
        )}
      </span>
      {description}
    </span>
  );
}
