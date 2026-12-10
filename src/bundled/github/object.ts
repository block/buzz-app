// What the panel shows for a GitHub repository, issue or commit link: read
// with the person's `gh` sign-in when there is one, so private repositories
// work, else from the public API, and kept a while so one opened again shows
// at once. Pull requests are the store's (`pull-states`).
import { isRetryableRead, retryRead } from "../../features/relay/read-retry";
import { loadGitHubDetails, type GitHubDetails } from "./data";
import { GhUnavailable, GitHubError, type GitHubCli } from "./gh";
import type { PullChecklist } from "./pull";
import type { GitHubReference } from "./references";

export type GitHubObject = Readonly<{
  details: GitHubDetails;
  /** Pull requests read with `gh` only. */
  checklist?: PullChecklist | undefined;
  /** Read with `gh`, so with the person's own access. */
  signedIn: boolean;
}>;

export function loadGitHubObject(
  reference: GitHubReference,
  signal: AbortSignal,
  gh: GitHubCli | undefined,
): Promise<GitHubObject> {
  return retryRead(
    (signal) => readGitHubObject(reference, signal, gh),
    signal,
    (error) =>
      isRetryableRead(error) ||
      (error instanceof GitHubError &&
        (error.type === "INTERNAL" || error.type === "SERVICE_UNAVAILABLE")),
  );
}

/** A read this recent is the one a panel opening shows, without another. */
export const OBJECT_FRESH_MS = 10_000;
/** A link rested on again within this is not read ahead again. */
const OBJECT_AHEAD_MS = 60_000;
/** How long one nobody has read is kept to show at once when opened again. */
export const OBJECT_RETAIN_MS = 15 * 60_000;
/** How many reads links rested on may have in flight; a press always reads. */
const AHEAD_READS = 2;

/** The repositories, issues and commits the app has read: one store for
 * their links and the panel, so a read a link starts is the one the panel
 * shows, and one shown before shows at once when opened again. */
export type GitHubObjects = Readonly<{
  /** What was last read of it, while kept. */
  get(reference: GitHubReference): GitHubObject | undefined;
  /** What was read of it within `maxAge` ms, or else the read in flight, or
   * a new one. `signal` gives up waiting; the read finishes for whoever else
   * waits, and is kept. */
  read(
    reference: GitHubReference,
    options: Readonly<{ maxAge: number; signal: AbortSignal }>,
  ): Promise<GitHubObject>;
  /** Starts reading it before its panel opens, for whoever knows `gh`
   * answers. A link `pressed` is about to open, so its read is the opening's
   * own. One only rested on may never open: it is not read while a few such
   * reads are in flight, or within a minute of its last. */
  ahead(reference: GitHubReference, pressed: boolean): void;
}>;

export function createGitHubObjects(gh: GitHubCli | undefined): GitHubObjects {
  const held = new Map<string, { object: GitHubObject; readAt: number }>();
  const reading = new Map<string, Promise<GitHubObject>>();
  // GitHub names are not case-sensitive, as in the pull request store.
  const keyOf = (reference: GitHubReference) => reference.url.toLowerCase();
  const start = (reference: GitHubReference) => {
    const url = keyOf(reference);
    const found = reading.get(url);
    if (found) return found;
    const now = Date.now();
    for (const [other, { readAt }] of held)
      if (now - readAt >= OBJECT_RETAIN_MS) held.delete(other);
    const read = loadGitHubObject(reference, AbortSignal.timeout(20_000), gh)
      .then((object) => {
        held.set(url, { object, readAt: Date.now() });
        return object;
      })
      .finally(() => {
        reading.delete(url);
      });
    reading.set(url, read);
    return read;
  };
  return {
    get(reference) {
      const kept = held.get(keyOf(reference));
      return kept && Date.now() - kept.readAt < OBJECT_RETAIN_MS
        ? kept.object
        : undefined;
    },
    read(reference, { maxAge, signal }) {
      const kept = held.get(keyOf(reference));
      if (kept && Date.now() - kept.readAt < maxAge)
        return Promise.resolve(kept.object);
      if (signal.aborted) return Promise.reject(signal.reason);
      const read = start(reference);
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        read
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", abort));
      });
    },
    ahead(reference, pressed) {
      const url = keyOf(reference);
      const kept = held.get(url);
      if (
        reading.has(url) ||
        (kept &&
          Date.now() - kept.readAt <
            (pressed ? OBJECT_FRESH_MS : OBJECT_AHEAD_MS))
      )
        return;
      if (!pressed && reading.size >= AHEAD_READS) return;
      // The panel shows why a read failed, when it opens.
      start(reference).catch(() => {});
    },
  };
}

async function readGitHubObject(
  reference: GitHubReference,
  signal: AbortSignal,
  gh: GitHubCli | undefined,
): Promise<GitHubObject> {
  if (gh)
    try {
      return {
        details: await loadSignedIn(gh, reference, signal),
        signedIn: true,
      };
    } catch (error) {
      if (!(error instanceof GhUnavailable)) throw readable(error);
    }
  return {
    details: await loadGitHubDetails(reference, signal),
    signedIn: false,
  };
}

/** GitHub's reason in words a person can act on. */
export function readable(error: unknown) {
  if (error instanceof GitHubError && error.type === "NOT_FOUND")
    return new Error(
      "GitHub couldn’t find this, or your GitHub account can’t see it.",
    );
  return error instanceof Error ? error : new Error(String(error));
}

type Login = { login?: string } | null | undefined;
type ObjectData = {
  repository: {
    description?: string | null;
    stargazerCount?: number;
    primaryLanguage?: { name: string } | null;
    defaultBranchRef?: { name: string } | null;
    owner?: Login;
    issueOrPullRequest?: {
      __typename: "Issue" | "PullRequest";
      title: string;
      body?: string;
      bodyHTML?: string;
      state: "OPEN" | "CLOSED" | "MERGED";
      isDraft?: boolean;
      author?: (Login & { avatarUrl?: string }) | null;
      comments?: { totalCount: number };
    } | null;
    object?: {
      message?: string;
      author?: { name?: string; user?: Login } | null;
    } | null;
  } | null;
};

const queries = {
  repository: `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
    description stargazerCount primaryLanguage{name} defaultBranchRef{name} owner{login}}}`,
  issue: `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){
    issueOrPullRequest(number:$number){__typename
      ... on Issue{title body bodyHTML state author{login avatarUrl} comments{totalCount}}
      ... on PullRequest{title body bodyHTML state isDraft author{login avatarUrl} comments{totalCount}}}}}`,
  commit: `query($owner:String!,$name:String!,$sha:String!){repository(owner:$owner,name:$name){
    object(expression:$sha){... on Commit{message author{name user{login}}}}}}`,
};

const userUrl = (name: string | undefined) =>
  name && /^[a-z0-9-]+$/i.test(name)
    ? `https://github.com/${encodeURIComponent(name)}`
    : undefined;

async function loadSignedIn(
  gh: GitHubCli,
  reference: GitHubReference,
  signal: AbortSignal,
): Promise<GitHubDetails> {
  const kind = reference.kind === "pull" ? "issue" : reference.kind;
  const [owner, name] = reference.repository.split("/");
  const id = reference.url.split("/").at(-1) ?? "";
  const data = await gh<ObjectData>(
    queries[kind],
    kind === "issue"
      ? { owner, name, number: Number(id) }
      : kind === "commit"
        ? { owner, name, sha: id }
        : { owner, name },
    signal,
  );
  const repository = data.repository;
  if (!repository) throw new GitHubError("Not found", "NOT_FOUND");
  if (kind === "repository") {
    const facts: GitHubDetails["facts"] = [];
    if (repository.stargazerCount !== undefined)
      facts.push(["Stars", repository.stargazerCount]);
    if (repository.primaryLanguage)
      facts.push(["Language", repository.primaryLanguage.name]);
    if (repository.defaultBranchRef)
      facts.push(["Default branch", repository.defaultBranchRef.name]);
    const author = repository.owner?.login ?? "";
    return {
      title: reference.repository,
      body: repository.description ?? "",
      state: "",
      author,
      authorUrl: userUrl(author),
      facts,
    };
  }
  if (kind === "commit") {
    const commit = repository.object;
    if (!commit?.message) throw new GitHubError("Not found", "NOT_FOUND");
    const [title = "", ...body] = commit.message.split("\n");
    const account = commit.author?.user?.login;
    return {
      title,
      body: body.join("\n").trim(),
      state: "",
      author: account ?? commit.author?.name ?? "",
      authorUrl: userUrl(account),
      facts: [],
    };
  }
  const issue = repository.issueOrPullRequest;
  if (!issue) throw new GitHubError("Not found", "NOT_FOUND");
  const author = issue.author?.login;
  return {
    title: issue.title,
    body: issue.body ?? "",
    bodyHtml: issue.bodyHTML || undefined,
    state:
      issue.state === "MERGED"
        ? "Merged"
        : issue.state === "CLOSED"
          ? "closed"
          : issue.isDraft
            ? "Draft"
            : "open",
    author: author ?? "ghost",
    authorUrl: userUrl(author),
    authorAvatar:
      issue.author?.avatarUrl &&
      /^https:\/\/avatars\.githubusercontent\.com\//.test(
        issue.author.avatarUrl,
      )
        ? issue.author.avatarUrl
        : undefined,
    facts: issue.comments ? [["Comments", issue.comments.totalCount]] : [],
  };
}
