import { useRef } from "react";
import {
  ArrowLeftIcon,
  CodeIcon,
  PlusIcon,
  XIcon,
} from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Field } from "../../shared/design-system/ui/Field";
import { InlineHeader } from "../../shared/design-system/ui/Header";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Input } from "../../shared/design-system/ui/Input";
import { InputGroup } from "../../shared/design-system/ui/InputGroup";
import { Select } from "../../shared/design-system/ui/Select";
import {
  ANY_PAGERDUTY,
  names,
  PAGERDUTY_EVENTS,
  type PagerDutyFilter,
  pagerDutyFilter,
  parsePagerDutyFilter,
  URGENCIES,
} from "./pagerduty-filter";
import { choices, CodeField } from "./fields";
import {
  buildFilter,
  FILTER_SERVICES,
  GITHUB_EVENTS,
  githubFilter,
  parseBuildFilter,
  parseGitHubFilter,
  pipelineSlug,
  RESULTS,
} from "./filters";
import styles from "./Webhooks.module.css";

export function filterDraft(saved: string | undefined, provider?: string) {
  const source = saved ?? "";
  const pager = parsePagerDutyFilter(source);
  const build = parseBuildFilter(source);
  const github = parseGitHubFilter(source);
  // A saved expression always wins over a hint from the sender's name.
  const preset = build
    ? "buildkite"
    : github
      ? "github"
      : pager
        ? "pagerduty"
        : undefined;
  const service: string =
    preset ?? FILTER_SERVICES.find(([id]) => id === provider)?.[0] ?? "";
  const event: string = github?.event ?? "pull_request.opened";
  const advanced = saved !== undefined && !preset && source !== "true";
  return {
    service,
    all: source === "true",
    advanced,
    custom: advanced ? source : undefined,
    build: build ?? { pipelines: [], branch: "", result: "failed" },
    input: "",
    repo: github?.repo ?? "",
    event,
    pager: pager ?? ANY_PAGERDUTY,
    services: pager?.services.join(", ") ?? "",
    teams: pager?.teams.join(", ") ?? "",
  };
}

type Draft = ReturnType<typeof filterDraft>;
const splitPipelines = (text: string) =>
  text
    .split(/[,\n\r\t]+/)
    .map((part) => part.trim())
    .filter(Boolean);

export function draftFilter(draft: Draft) {
  if (draft.advanced && draft.custom !== undefined) return draft.custom;
  if (draft.all) return "true";
  switch (draft.service) {
    case "buildkite":
      return buildFilter({
        ...draft.build,
        pipelines: [...draft.build.pipelines, ...splitPipelines(draft.input)],
      });
    case "github":
      return githubFilter(draft.repo, draft.event);
    case "pagerduty":
      return pagerDutyFilter(draft.pager);
    default:
      return "";
  }
}

function PipelineField({
  pipelines,
  input,
  disabled,
  onChange,
}: {
  pipelines: readonly string[];
  input: string;
  disabled: boolean;
  onChange: (pipelines: readonly string[], input: string) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const invalid =
    !disabled && splitPipelines(input).some((part) => !pipelineSlug(part));

  function add(text: string) {
    const parts = splitPipelines(text);
    const slugs = parts.map(pipelineSlug);
    // Never silently save just the valid half of a paste.
    if (slugs.includes("")) return onChange(pipelines, parts.join(", "));
    onChange([...new Set([...pipelines, ...slugs])], "");
    field.current?.focus();
  }

  return (
    <Field
      label="Pipelines"
      description={
        pipelines.length
          ? undefined
          : "Press Enter to add a pipeline, or paste a comma-separated list."
      }
      error={
        invalid
          ? "Use a pipeline name like checkout or a Buildkite pipeline or build link."
          : undefined
      }
    >
      <InputGroup
        trailing={
          <IconButton
            size="xs"
            aria-label="Add pipeline"
            title="Add pipeline"
            icon={<PlusIcon size={16} aria-hidden="true" />}
            disabled={disabled || !input.trim() || invalid}
            onClick={() => add(input)}
          />
        }
      >
        <Input
          ref={field}
          value={input}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={
            pipelines.length ? "Add another pipeline" : "Pipeline name or link"
          }
          disabled={disabled}
          onValueChange={(value) => onChange(pipelines, value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              add(input);
            } else if (
              event.key === "Backspace" &&
              !input &&
              pipelines.length
            ) {
              onChange(pipelines.slice(0, -1), "");
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            const { selectionStart, selectionEnd } = event.currentTarget;
            if (
              !pasted ||
              (input &&
                selectionStart === selectionEnd &&
                !/[,\n\r\t]/.test(pasted))
            )
              return;
            event.preventDefault();
            add(
              input.slice(0, selectionStart ?? 0) +
                pasted +
                input.slice(selectionEnd ?? 0),
            );
          }}
        />
      </InputGroup>
      {pipelines.length > 0 && (
        <div className={styles.pipelineChips}>
          {pipelines.map((slug) => (
            <Button
              key={slug}
              variant="subtle"
              size="sm"
              aria-label={`Remove ${slug}`}
              disabled={disabled}
              onClick={() => {
                onChange(
                  pipelines.filter((item) => item !== slug),
                  input,
                );
                field.current?.focus();
              }}
            >
              <span className={styles.pipelineName} title={slug}>
                {slug}
              </span>
              <XIcon size={14} aria-hidden="true" />
            </Button>
          ))}
        </div>
      )}
    </Field>
  );
}

export function FilterEditor({
  draft,
  disabled,
  knownProvider,
  onChange,
}: {
  draft: Draft;
  disabled: boolean;
  knownProvider: boolean;
  onChange: (next: Draft) => void;
}) {
  const { service, all, advanced, custom, build, repo, event, pager } = draft;
  const label = FILTER_SERVICES.find(([id]) => id === service)?.[1];
  // Changing a filter replaces an expression written under Advanced.
  function update(change: Partial<Draft>) {
    onChange({ ...draft, custom: undefined, ...change });
  }
  const changeService = (service: string) => update({ service });
  // Keep fields and their values in place so the All events switch stays put.
  const inactive = disabled || all;
  return (
    <>
      <InlineHeader
        flush
        title={advanced ? "Advanced" : label ? `${label} filters` : "Filters"}
        actions={
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => update({ advanced: !advanced, custom })}
          >
            {advanced ? (
              <ArrowLeftIcon size={16} aria-hidden="true" />
            ) : (
              <CodeIcon size={16} aria-hidden="true" />
            )}
            {advanced ? "Back to filters" : "Advanced"}
          </Button>
        }
      />
      {!advanced &&
        !label &&
        (knownProvider ? (
          <p className={styles.help}>
            Choose all events or write a filter under Advanced.
          </p>
        ) : (
          <Select
            label="Service"
            variant="field"
            placeholder="Choose a service for filters"
            value={service}
            groups={choices(FILTER_SERVICES)}
            disabled={inactive}
            onValueChange={changeService}
          />
        ))}
      {!advanced && service === "buildkite" && (
        <>
          <PipelineField
            pipelines={build.pipelines}
            input={draft.input}
            disabled={inactive}
            onChange={(pipelines, input) =>
              update({ build: { ...build, pipelines }, input })
            }
          />
          <div className={styles.pair}>
            <Field label="Branch">
              <Input
                value={build.branch}
                placeholder="Any branch"
                disabled={inactive}
                onValueChange={(branch) =>
                  update({ build: { ...build, branch } })
                }
              />
            </Field>
            <Select
              label="When"
              variant="field"
              value={build.result}
              disabled={inactive}
              groups={choices(RESULTS)}
              onValueChange={(result) =>
                update({ build: { ...build, result } })
              }
            />
          </div>
        </>
      )}
      {!advanced && service === "github" && (
        <>
          <Field
            label="Repository"
            error={
              !inactive && repo.trim() && !githubFilter(repo, event)
                ? "Enter a repository like example-org/app."
                : undefined
            }
          >
            <Input
              placeholder="owner/repository"
              disabled={inactive}
              value={repo}
              onValueChange={(repo) => update({ repo })}
            />
          </Field>
          <Select
            label="Events"
            variant="field"
            value={event}
            disabled={inactive}
            groups={choices(GITHUB_EVENTS)}
            onValueChange={(event) => update({ event })}
          />
        </>
      )}
      {!advanced && service === "pagerduty" && (
        <>
          <div className={styles.pair}>
            <Select
              label="Events"
              variant="field"
              value={pager.events}
              disabled={inactive}
              groups={choices(PAGERDUTY_EVENTS)}
              onValueChange={(events) =>
                update({ pager: { ...pager, events } })
              }
            />
            <Select
              label="Urgency"
              variant="field"
              value={pager.urgency}
              disabled={inactive}
              groups={choices(URGENCIES)}
              onValueChange={(urgency) =>
                update({
                  pager: {
                    ...pager,
                    urgency: urgency as PagerDutyFilter["urgency"],
                  },
                })
              }
            />
          </div>
          <div className={styles.pair}>
            <Field label="Services">
              <Input
                value={draft.services}
                placeholder="All services"
                disabled={inactive}
                onValueChange={(services) =>
                  update({
                    services,
                    pager: { ...pager, services: names(services) },
                  })
                }
              />
            </Field>
            <Field label="Teams">
              <Input
                value={draft.teams}
                placeholder="All teams"
                disabled={inactive}
                onValueChange={(teams) =>
                  update({ teams, pager: { ...pager, teams: names(teams) } })
                }
              />
            </Field>
          </div>
          <p className={styles.hint}>
            Separate service or team names and IDs with commas.
          </p>
        </>
      )}
      {advanced ? (
        <CodeField
          label="Filter"
          rows={5}
          description="Use a CEL expression over event and payload."
          value={custom ?? draftFilter(draft)}
          disabled={disabled}
          onChange={(custom) => update({ custom })}
        />
      ) : (
        <div className={styles.filterActions}>
          <Checkbox
            label="All events"
            checked={all}
            disabled={disabled}
            onCheckedChange={(all) => update({ all })}
          />
          {label && !knownProvider && (
            <Select
              label="Change service"
              variant="compact"
              appearance="link"
              valueLabel="Change service"
              value={service}
              groups={choices(FILTER_SERVICES)}
              disabled={inactive}
              onValueChange={changeService}
            />
          )}
        </div>
      )}
      {all && !advanced && (
        <p className={styles.help}>A busy service can send many messages.</p>
      )}
    </>
  );
}
