import { useContext, useEffect, useRef, type ReactNode } from "react";
import {
  LinkInteractiveContext,
  LinkLabelContext,
} from "../../features/conversation/LinkLabelContext";
import { GitCommitIcon } from "../../shared/design-system/icons/index";
import inlineStyles from "../../shared/InlineReference.module.css";
import { LinkLabel } from "../links/InlineLink";
import { CodeLinkLabel } from "./CodePreview";
import { PullLink } from "./PullLink";
import type { PullStates } from "./pull-states";
import { parseGitHubReference, type GitHubReference } from "./references";
import styles from "./GitHub.module.css";

/** Starts reading what a link opens before it is clicked: `pressed` when the
 * click is under way, else the pointer came to rest on it. */
export type ReadAhead = (reference: GitHubReference, pressed: boolean) => void;

/** How long the pointer rests on a link before it is read, so one only
 * passed over is not. */
export const REST_MS = 100;

/** Reads ahead for the link it holds. A press reads at once: GitHub takes
 * most of a second to answer, and the click lands part of it later. */
function Intent({
  ahead,
  children,
}: {
  ahead(pressed: boolean): void;
  children: ReactNode;
}) {
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(rest.current), []);
  return (
    <span
      className={styles.linkIntent}
      onPointerEnter={(event) => {
        // A finger has no rest: it scrolls, or taps.
        if (event.pointerType === "touch") return;
        clearTimeout(rest.current);
        rest.current = setTimeout(() => ahead(false), REST_MS);
      }}
      onPointerLeave={() => clearTimeout(rest.current)}
      onPointerDown={(event) => {
        // A modified click opens it in the browser, which reads its own.
        if (
          event.pointerType === "touch" ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        clearTimeout(rest.current);
        ahead(true);
      }}
    >
      {children}
    </span>
  );
}

/** A GitHub link in a message, named by what it links to: `owner/repo`, a
 * pull request or issue with its state, `repo@abc1234`, or a file and its
 * lines. An authored label stays. */
export function GitHubLink({
  url,
  states,
  ahead,
}: {
  url: string;
  states: PullStates;
  /** Absent, nothing is read before the click. */
  ahead?: ReadAhead | undefined;
}) {
  const authored = useContext(LinkLabelContext) !== undefined;
  // A composer decoration or preview is not clicked through.
  const live = useContext(LinkInteractiveContext);
  const reference = parseGitHubReference(url, { pullSubtargets: true });
  if (!reference) return <CodeLinkLabel url={url} />;
  // What the panel shows: a pull request's files page opens on GitHub.
  const opens = parseGitHubReference(url);
  let content: ReactNode;
  if (reference.kind === "repository")
    content = (
      <LinkLabel
        href={url}
        {...(!authored && { label: reference.repository })}
      />
    );
  else if (reference.kind === "commit") {
    const repo = reference.repository.slice(
      reference.repository.indexOf("/") + 1,
    );
    content = (
      <LinkLabel
        href={url}
        {...(!authored && { label: `${repo}@${reference.label}` })}
        icon={
          <GitCommitIcon aria-hidden="true" className={inlineStyles.icon} />
        }
      />
    );
  } else content = <PullLink url={url} states={states} />;
  return ahead && live && opens ? (
    <Intent ahead={(pressed) => ahead(opens, pressed)}>{content}</Intent>
  ) : (
    content
  );
}
