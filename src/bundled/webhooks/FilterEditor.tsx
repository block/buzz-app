import { useState } from "react";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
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
  type BuildFilter,
  buildFilter,
  FILTER_MODES,
  GITHUB_EVENTS,
  githubFilter,
  parseBuildFilter,
  parseGitHubFilter,
  pipelineSlug,
  RESULTS,
} from "./filters";
import styles from "./Webhooks.module.css";

export function FilterEditor({
  value,
  suggestion,
  disabled,
  onChange,
}: {
  value: string;
  suggestion?: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [initial] = useState(value);
  const pagerDuty = parsePagerDutyFilter(initial);
  const buildkite = parseBuildFilter(initial);
  const github = parseGitHubFilter(initial);
  const [mode, setMode] = useState<string>(
    !initial
      ? (suggestion ?? "")
      : initial === "true"
        ? "all"
        : pagerDuty
          ? "pagerduty"
          : buildkite
            ? "buildkite"
            : github
              ? "github"
              : "custom",
  );
  const [filter, setFilter] = useState(pagerDuty ?? ANY_PAGERDUTY);
  const [services, setServices] = useState(filter.services.join(", "));
  const [teams, setTeams] = useState(filter.teams.join(", "));
  const [build, setBuild] = useState<BuildFilter>(
    buildkite ?? { pipeline: "", branch: "", result: "failed" },
  );
  const [repo, setRepo] = useState(github?.repo ?? "");
  const [event, setEvent] = useState<string>(
    github?.event ?? "pull_request.opened",
  );
  const [custom, setCustom] = useState<string>();

  function update(change: Partial<PagerDutyFilter>) {
    const next = { ...filter, ...change };
    setFilter(next);
    onChange(pagerDutyFilter(next));
  }

  function updateBuild(change: Partial<BuildFilter>) {
    const next = { ...build, ...change };
    setBuild(next);
    onChange(buildFilter(next));
  }

  function switchMode(next: string) {
    if (next === mode) return;
    if (mode === "custom") setCustom(value);
    setMode(next);
    switch (next) {
      case "all":
        return onChange("true");
      case "pagerduty":
        return onChange(pagerDutyFilter(filter));
      case "buildkite":
        return onChange(buildFilter(build));
      case "github":
        return onChange(githubFilter(repo, event));
      case "custom":
        return onChange(custom ?? value);
    }
  }

  return (
    <>
      <Select
        label="Which updates?"
        variant="field"
        placeholder="Choose updates"
        description={
          suggestion &&
          mode &&
          suggestion !== mode &&
          mode !== "custom" &&
          mode !== "all"
            ? "This choice differs from the integration’s name. Check the service with your admin or you may miss updates."
            : undefined
        }
        value={mode}
        disabled={disabled}
        groups={choices(FILTER_MODES)}
        onValueChange={switchMode}
      />
      {mode === "custom" && (
        <CodeField
          label="Filter"
          description='A CEL expression over event and payload, such as event.provider == "pagerduty".'
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      )}
      {mode === "all" && (
        <p className={styles.help}>A busy service can send many messages.</p>
      )}
      {mode === "buildkite" && (
        <>
          <Field
            label="Which pipeline?"
            description="Paste the link to its page in Buildkite."
            error={
              build.pipeline.trim() && !pipelineSlug(build.pipeline)
                ? "Paste a Buildkite pipeline link or enter a name like checkout."
                : undefined
            }
          >
            <Input
              value={build.pipeline}
              placeholder="checkout"
              disabled={disabled}
              onValueChange={(pipeline) => updateBuild({ pipeline })}
            />
          </Field>
          <div className={styles.pair}>
            <Field label="Branch" description="Leave empty for every branch.">
              <Input
                value={build.branch}
                placeholder="Any branch"
                disabled={disabled}
                onValueChange={(branch) => updateBuild({ branch })}
              />
            </Field>
            <Select
              label="When"
              variant="field"
              value={build.result}
              disabled={disabled}
              groups={choices(RESULTS)}
              onValueChange={(result) => updateBuild({ result })}
            />
          </div>
        </>
      )}
      {mode === "github" && (
        <>
          <Field
            label="Repository"
            description="Use the owner and repository name."
            error={
              repo.trim() && !githubFilter(repo, event)
                ? "Enter a repository like example-org/app."
                : undefined
            }
          >
            <Input
              placeholder="example-org/app"
              disabled={disabled}
              value={repo}
              onValueChange={(name) => {
                setRepo(name);
                onChange(githubFilter(name, event));
              }}
            />
          </Field>
          <Select
            label="Events"
            variant="field"
            value={event}
            disabled={disabled}
            groups={choices(GITHUB_EVENTS)}
            onValueChange={(type) => {
              setEvent(type);
              onChange(githubFilter(repo, type));
            }}
          />
        </>
      )}
      {mode === "pagerduty" && (
        <>
          <Select
            label="Events"
            variant="field"
            value={filter.events}
            disabled={disabled}
            groups={choices(PAGERDUTY_EVENTS)}
            onValueChange={(events) => update({ events })}
          />
          <Field
            label="Services"
            description="Names or IDs, separated by commas. Leave blank for all services."
          >
            <Input
              value={services}
              disabled={disabled}
              onValueChange={(text) => {
                setServices(text);
                update({ services: names(text) });
              }}
            />
          </Field>
          <Field
            label="Teams"
            description="Names or IDs, separated by commas. Leave blank for all teams."
          >
            <Input
              value={teams}
              disabled={disabled}
              onValueChange={(text) => {
                setTeams(text);
                update({ teams: names(text) });
              }}
            />
          </Field>
          <Select
            label="Urgency"
            variant="field"
            value={filter.urgency}
            disabled={disabled}
            groups={choices(URGENCIES)}
            onValueChange={(urgency) =>
              update({ urgency: urgency as PagerDutyFilter["urgency"] })
            }
          />
        </>
      )}
    </>
  );
}
