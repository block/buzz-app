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

export function GitInstallDetails({
  repository,
  commit,
  pluginIds,
}: {
  repository: string;
  commit: string;
  pluginIds: readonly string[];
}) {
  const owner = /^https:\/\/github\.com\/([a-z0-9-]+)\/[\w.-]+\/?$/i.exec(
    repository,
  )?.[1];
  return (
    <dl className="m-0 mb-4 grid grid-cols-1 gap-x-6 gap-y-3 rounded-[var(--radius-row)] bg-surface-inset p-4 text-body-sm wrap-anywhere sm:grid-cols-2">
      <div className="min-w-0">
        <dt className="text-caption text-metadata">Repository</dt>
        <dd className="m-0">
          <CheckoutValue
            value={repository}
            label={repository.replace(/^https:\/\//, "")}
          />
        </dd>
      </div>
      {owner && (
        <div>
          <dt className="text-caption text-metadata">Repo owner</dt>
          <dd className="m-0">{owner}</dd>
        </div>
      )}
      <div>
        <dt className="text-caption text-metadata">
          {pluginIds.length === 1 ? "Plugin ID" : "Plugin IDs"}
        </dt>
        <dd className="m-0">
          <code>{pluginIds.join(", ")}</code>
        </dd>
      </div>
      <div>
        <dt className="text-caption text-metadata">Commit</dt>
        <dd className="m-0">
          <CheckoutValue value={commit} label={commit.slice(0, 8)} />
        </dd>
      </div>
    </dl>
  );
}

export function checkoutDescription(
  summary:
    | {
        id: string;
        source: string;
        release?: { label: string; value: string } | undefined;
      }
    | undefined,
  description?: string,
) {
  if (!summary) return description;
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
