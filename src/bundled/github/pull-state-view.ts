// How a pull request's state looks and reads, the same in the sidebar, the
// panel and links in messages, and an issue's in links.
import {
  CheckCircleIcon,
  GitHubIssueIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  XCircleIcon,
} from "../../shared/design-system/icons/index";
import type { PullState } from "./pull-states";

/** GitHub's own glyphs for a pull request's states. */
export const stateIcons = {
  open: GitPullRequestIcon,
  draft: GitPullRequestDraftIcon,
  closed: GitPullRequestClosedIcon,
  merged: GitMergeIcon,
};

/** Whether `state` is an open pull request with every approval it needs. A
 * draft is never approved here, as it cannot merge either way. */
export const pullApproved = (state: PullState | undefined) =>
  state?.state === "open" && state.review === "approved";

/** A pull request's glyph for `state`, in links, the Solo sidebar and the
 * chat's header: an approved one is a checkmark, shown green. */
export function pullLinkIcon(state: PullState | undefined) {
  if (pullApproved(state)) return CheckCircleIcon;
  return stateIcons[state?.state ?? "open"];
}

/** An issue's: one completed is checked off, as on GitHub, and one not
 * planned is crossed out. */
export const issueIcons = {
  open: GitHubIssueIcon,
  completed: CheckCircleIcon,
  "not planned": XCircleIcon,
};

type Read = Readonly<{
  state?: PullState | undefined;
  /** It could not be read. */
  failed?: boolean | undefined;
}>;

/** The words for what the icon shows. */
export function describePull({ state, failed }: Read) {
  if (failed) return "Pull request, unavailable";
  if (!state) return "Pull request";
  const notes = [state.state === "draft" ? "draft" : state.state];
  if (state.state === "open" || state.state === "draft") {
    if (state.review) notes.push(state.review);
    if (state.checks === "failure") notes.push("checks failing");
    if (state.checks === "pending") notes.push("checks running");
    if (state.conflicts) notes.push("conflicts");
  }
  return `Pull request, ${notes.join(", ")}`;
}

/** The tone a pull request shows: its state, or whether an open one needs
 * attention; approved is green while checks run. */
export function pullTone({ state }: Read) {
  if (!state) return "unknown";
  if (state.state !== "open") return state.state;
  if (state.checks === "failure" || state.conflicts) return "failure";
  if (pullApproved(state)) return "open";
  return state.checks === "pending" ? "pending" : "open";
}

/** What an issue's icon shows: open, or why it was closed. */
export const issueState = (state: PullState) =>
  state.state === "closed" ? (state.reason ?? "completed") : "open";

/** The words for what an issue's icon shows. */
export function describeIssue({ state, failed }: Read) {
  if (failed) return "Issue, unavailable";
  if (!state) return "Issue";
  const shown = issueState(state);
  return shown === "open" ? "Issue, open" : `Issue, closed as ${shown}`;
}
