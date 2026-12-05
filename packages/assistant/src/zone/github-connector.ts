/**
 * The Assistant's connector to GitHub (README "GitHub for the Assistant"):
 * read-only by construction (ADR-0004). This interface has no way to write
 * anything: no comment, no issue, no label, no merge. The real connector
 * reaches GitHub only through the Assistant gateway, which holds the
 * Assistant's own token (never the factory's) and forwards only GETs on its
 * allow-list (github-gateway-connector.ts).
 */
import { isGitHubRepo } from "../gateway-protocol.ts";
import { NotConnectedError } from "./connectors.ts";

/** An issue or pull request as GitHub's search finds it: its facts, never its body. */
export interface GitHubIssueHit {
  /** `owner/name`. */
  readonly repo: string;
  readonly number: number;
  readonly kind: "issue" | "pr";
  readonly title: string;
  readonly state: "open" | "closed";
  /** The author's login. */
  readonly author: string;
  /** ISO-8601. */
  readonly updatedAt: string;
  readonly link: string;
  readonly labels: readonly string[];
  /** How many comments it has. */
  readonly comments: number;
  /** A pull request still in draft. */
  readonly draft?: boolean;
}

export interface GitHubSearchQuery {
  /** Words and GitHub search qualifiers (`repo:owner/name`, `author:login`, `is:open`…). */
  readonly text: string;
  /** Issues or pull requests only; both when neither this nor the text says. */
  readonly kind?: "issue" | "pr";
  readonly state?: "open" | "closed";
  readonly limit?: number;
}

/** One issue or pull request: `owner/name` and its number. */
export interface GitHubItemRef {
  readonly repo: string;
  readonly number: number;
}

/** A comment on an issue or pull request, cut at GITHUB_COMMENT_MAX characters. */
export interface GitHubComment {
  readonly author: string;
  /** ISO-8601. */
  readonly createdAt: string;
  readonly body: string;
  /** Its body was cut short. */
  readonly truncated?: true;
}

/** A pull request review, cut like a comment. */
export interface GitHubReview {
  readonly author: string;
  readonly state: "approved" | "changes_requested" | "commented" | "dismissed" | "pending";
  /** ISO-8601. */
  readonly submittedAt: string;
  readonly body: string;
  readonly truncated?: true;
}

/** CI's overall result: something failed, something is still running, everything passed, or there is nothing to report. */
export type GitHubCiResult = "failure" | "pending" | "success" | "none";

/** A check run, workflow run or commit status that failed (failure, error, timed out, cancelled, needing action, or failing to start). */
export interface GitHubFailedCheck {
  readonly name: string;
  /** GitHub's conclusion, e.g. `failure` or `timed_out`. */
  readonly conclusion: string;
  readonly link: string;
}

/** How a commit's check runs (or workflow runs, or commit statuses) went. Skipped and neutral ones count as passed. */
export interface GitHubCiTally {
  readonly result: GitHubCiResult;
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly pending: number;
  readonly failures: readonly GitHubFailedCheck[];
}

/** What GitHub wouldn't let the token read (say, a token without Actions), instead of a tally. */
export interface GitHubUnreadable {
  readonly unreadable: string;
}

/**
 * An issue or pull request as github_read returns it, bounded in size: its
 * body cut at GITHUB_READ_BODY_CUT characters, its latest GITHUB_COMMENTS_MAX
 * comments and GITHUB_REVIEWS_MAX reviews, each cut at GITHUB_COMMENT_MAX.
 */
export interface GitHubItem {
  readonly repo: string;
  readonly number: number;
  readonly kind: "issue" | "pr";
  readonly title: string;
  readonly state: "open" | "closed";
  readonly author: string;
  /** ISO-8601. */
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly link: string;
  readonly labels: readonly string[];
  readonly body: string;
  readonly bodyTruncated?: true;
  /** How many comments it has in all; `comments` holds the latest of them. */
  readonly commentCount: number;
  readonly comments: readonly GitHubComment[];
  /** A pull request's. */
  readonly draft?: boolean;
  readonly merged?: boolean;
  /** Its branch, and the branch it would merge into. */
  readonly head?: string;
  readonly base?: string;
  readonly reviews?: readonly GitHubReview[];
  /** Its head commit's check runs. */
  readonly checks?: GitHubCiTally | GitHubUnreadable;
  /** How many files it changes, and the first GITHUB_PR_FILES_MAX of them by name (or why GitHub wouldn't list them). */
  readonly changedFiles?: number;
  readonly files?: readonly string[] | GitHubUnreadable;
}

export interface GitHubFileQuery {
  readonly repo: string;
  /** A file or folder; the repo's top folder when left out. */
  readonly path?: string;
  /** A branch, tag or commit; the default branch when left out. */
  readonly ref?: string;
}

/** A text file as github_file returns it, cut at GITHUB_FILE_TEXT_MAX characters. */
export interface GitHubFile {
  readonly kind: "file";
  readonly repo: string;
  readonly path: string;
  /** As asked; absent for the default branch. */
  readonly ref?: string;
  /** In bytes. */
  readonly size: number;
  readonly text: string;
  readonly truncated: boolean;
  readonly link: string;
}

export interface GitHubFolderEntry {
  readonly name: string;
  readonly path: string;
  readonly type: "file" | "dir" | "symlink" | "submodule";
  /** A file's, in bytes. */
  readonly size?: number;
}

/** A folder's listing, at most GITHUB_FOLDER_MAX entries. */
export interface GitHubFolder {
  readonly kind: "folder";
  readonly repo: string;
  readonly path: string;
  readonly ref?: string;
  readonly entries: readonly GitHubFolderEntry[];
  readonly truncated: boolean;
}

export interface GitHubCiQuery {
  readonly repo: string;
  /** A pull request, by number: its head commit. */
  readonly pr?: number;
  /** A branch, tag or commit; the default branch when neither this nor `pr` is given. */
  readonly ref?: string;
}

/** CI for one commit as github_ci reports it: overall, then its check runs, its workflow runs and its commit statuses. */
export interface GitHubCiReport {
  readonly repo: string;
  /** What was asked about: `PR #14`, a ref, or `the default branch`. */
  readonly target: string;
  readonly sha: string;
  /** Across all three: failure if anything failed, else pending if anything runs, else success, or none. */
  readonly result: GitHubCiResult;
  readonly checkRuns: GitHubCiTally | GitHubUnreadable;
  readonly workflowRuns: GitHubCiTally | GitHubUnreadable;
  /** Commit statuses, from services that report them instead of check runs: `failure` and `error` fail. */
  readonly statuses: GitHubCiTally | GitHubUnreadable;
}

export interface GitHubConnector {
  /** Issues and pull requests matching the query, most recently updated first. */
  search(query: GitHubSearchQuery): Promise<readonly GitHubIssueHit[]>;
  /** One issue or pull request with its comments, and a pull request's reviews and checks. */
  read(ref: GitHubItemRef): Promise<GitHubItem>;
  /** A text file, or a folder's listing. */
  file(query: GitHubFileQuery): Promise<GitHubFile | GitHubFolder>;
  /** A pull request's or a ref's CI: check runs, workflow runs and commit statuses. */
  ci(query: GitHubCiQuery): Promise<GitHubCiReport>;
}

export const DEFAULT_GITHUB_LIMIT = 20;
/** The longest issue or pull request body github_read returns, in characters. */
export const GITHUB_READ_BODY_CUT = 4_000;
/** The longest comment or review it returns. */
export const GITHUB_COMMENT_MAX = 1_000;
/** How many of the latest comments it returns. */
export const GITHUB_COMMENTS_MAX = 20;
/** How many of the latest reviews it returns. */
export const GITHUB_REVIEWS_MAX = 10;
/** How many of a pull request's changed files it names. */
export const GITHUB_PR_FILES_MAX = 100;
/** The longest text github_file returns, in characters. */
export const GITHUB_FILE_TEXT_MAX = 100_000;
/** The largest file github_file reads, in bytes: GitHub sends no larger file's content this way. */
export const GITHUB_FILE_BYTES_MAX = 1_000_000;
/** How many entries of a folder github_file lists. */
export const GITHUB_FOLDER_MAX = 300;

/** Where the owner can connect GitHub for the Assistant. */
export const CONNECT_GITHUB_HINT = "The owner can connect GitHub for the Assistant on the factory's Connections page (Settings → Connections).";

const notConnected = (what: string) => async (): Promise<never> => {
  throw new NotConnectedError(`GitHub isn't connected, so I can't ${what}.`, CONNECT_GITHUB_HINT);
};

/** No GitHub token: every lookup says GitHub isn't connected. */
export const NO_GITHUB: GitHubConnector = {
  search: notConnected("search issues and pull requests"),
  read: notConnected("read issues and pull requests"),
  file: notConnected("read files"),
  ci: notConnected("read CI status"),
};

/** Text cut at `max` characters, with an ellipsis, and whether it was. */
export function bounded(text: string, max: number): { text: string; truncated: boolean } {
  return text.length <= max ? { text, truncated: false } : { text: `${text.slice(0, max)}…`, truncated: true };
}

/** `owner/name` as given, checked, or a plain error the model can read. */
export function checkedRepo(repo: string): string {
  const trimmed = repo.trim();
  if (!isGitHubRepo(trimmed)) {
    throw new Error(`"${repo}" isn't a GitHub repo: give it as owner/name.`);
  }
  return trimmed;
}

/** An issue or pull request number, checked. */
export function checkedNumber(number: number): number {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${number} isn't an issue or pull request number.`);
  return number;
}

/** Conclusions that fail: a check run's or workflow run's, and a commit status's `failure` or `error`. */
const FAILED_CONCLUSIONS = new Set(["failure", "error", "timed_out", "cancelled", "action_required", "startup_failure"]);

/** A run as GitHub gives it, for tallying: its name, status, conclusion and link. */
export interface GitHubRunFacts {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly link: string;
}

/** How a set of runs went (GitHubCiTally). */
export function tally(runs: readonly GitHubRunFacts[]): GitHubCiTally {
  const pending = runs.filter((run) => run.status !== "completed");
  const failures = runs.filter((run) => run.status === "completed" && FAILED_CONCLUSIONS.has(run.conclusion ?? ""));
  const result: GitHubCiResult = failures.length > 0 ? "failure" : pending.length > 0 ? "pending" : runs.length > 0 ? "success" : "none";
  return {
    result,
    total: runs.length,
    passed: runs.length - pending.length - failures.length,
    failed: failures.length,
    pending: pending.length,
    failures: failures.map((run) => ({ name: run.name, conclusion: run.conclusion!, link: run.link })),
  };
}

/** The overall result of check runs, workflow runs and commit statuses: what was readable of them. */
export function overall(...tallies: readonly (GitHubCiTally | GitHubUnreadable)[]): GitHubCiResult {
  const results = tallies.flatMap((one) => ("result" in one ? [one.result] : []));
  for (const result of ["failure", "pending", "success"] as const) if (results.includes(result)) return result;
  return "none";
}

/** Whether the search text already says issue or PR (`is:issue`, `is:pr`, `type:pr`…). */
export function namesKind(text: string): boolean {
  return /(^|\s)(is|type):(issue|pr|pull-request)\b/i.test(text);
}

/** A query's words and qualifiers, as one GitHub search string, with its kind and state when given. */
export function searchText(query: GitHubSearchQuery, kind?: "issue" | "pr"): string {
  return [query.text.trim(), kind !== undefined && `is:${kind}`, query.state !== undefined && `is:${query.state}`].filter(Boolean).join(" ");
}

/** Issues and pull requests in memory, searched the way GitHub would (the qualifiers the Assistant uses), for tests and the demo. */
/** What an InMemoryGitHub can read beyond search: whole issues and PRs, files and folders, and CI reports. */
export interface InMemoryGitHubReads {
  readonly items?: readonly GitHubItem[];
  readonly files?: readonly (GitHubFile | GitHubFolder)[];
  /** Found by repo and target (`PR #14`, a ref, or `the default branch`). */
  readonly ci?: readonly GitHubCiReport[];
}

export class InMemoryGitHub implements GitHubConnector {
  readonly #issues: readonly GitHubIssueHit[];
  readonly #reads: InMemoryGitHubReads;
  constructor(issues: readonly GitHubIssueHit[] = [], reads: InMemoryGitHubReads = {}) {
    this.#issues = structuredClone(issues);
    this.#reads = structuredClone(reads);
  }

  async read(ref: GitHubItemRef): Promise<GitHubItem> {
    const repo = checkedRepo(ref.repo);
    const found = this.#reads.items?.find((item) => item.repo === repo && item.number === checkedNumber(ref.number));
    if (found === undefined) throw new Error(`GitHub answered 404 to /repos/${repo}/issues/${ref.number}: Not Found`);
    return structuredClone(found);
  }

  async file(query: GitHubFileQuery): Promise<GitHubFile | GitHubFolder> {
    const repo = checkedRepo(query.repo);
    const path = (query.path ?? "").split("/").filter((segment) => segment !== "").join("/");
    const found = this.#reads.files?.find((file) => file.repo === repo && file.path === path && file.ref === (query.ref?.trim() || undefined));
    if (found === undefined) throw new Error(`GitHub answered 404 to /repos/${repo}/contents/${path}: Not Found`);
    return structuredClone(found);
  }

  async ci(query: GitHubCiQuery): Promise<GitHubCiReport> {
    const repo = checkedRepo(query.repo);
    const target = query.pr !== undefined ? `PR #${query.pr}` : query.ref?.trim() || "the default branch";
    const found = this.#reads.ci?.find((report) => report.repo === repo && report.target === target);
    if (found === undefined) throw new Error(`GitHub gave no commit for ${target} on ${repo}.`);
    return structuredClone(found);
  }

  async search(query: GitHubSearchQuery): Promise<readonly GitHubIssueHit[]> {
    const words = searchText(query, query.kind).toLowerCase().split(/\s+/).filter((word) => word !== "");
    const qualified = (name: string) => words.filter((word) => word.startsWith(`${name}:`)).map((word) => word.slice(name.length + 1));
    const kinds = [...qualified("is"), ...qualified("type")].flatMap((value) => (value === "issue" ? ["issue"] : value === "pr" || value === "pull-request" ? ["pr"] : []));
    const states = [...qualified("is"), ...qualified("state")].filter((value) => value === "open" || value === "closed");
    const repos = qualified("repo");
    const authors = qualified("author");
    const text = words.filter((word) => !/^[a-z-]+:/.test(word));
    return this.#issues
      .filter(
        (hit) =>
          (kinds.length === 0 || kinds.includes(hit.kind)) &&
          (states.length === 0 || states.includes(hit.state)) &&
          (repos.length === 0 || repos.includes(hit.repo.toLowerCase())) &&
          (authors.length === 0 || authors.includes(hit.author.toLowerCase())) &&
          text.every((word) => hit.title.toLowerCase().includes(word)),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, query.limit ?? DEFAULT_GITHUB_LIMIT);
  }
}

/** What search finds of an issue or pull request: its facts, never its body. */
function hitOfItem(item: GitHubItem): GitHubIssueHit {
  const { repo, number, kind, title, state, author, updatedAt, link, labels, commentCount, draft } = item;
  return { repo, number, kind, title, state, author, updatedAt, link, labels, comments: commentCount, ...(draft === true && { draft }) };
}

/** A few made-up issues and pull requests on `demo-org/demo`, for trying the Assistant without a GitHub token: what the demo's search, reads and notifications show. */
export function demoGitHubItems(): readonly GitHubItem[] {
  return [
    {
      repo: "demo-org/demo",
      number: 7,
      kind: "pr",
      title: "Demo: fix the login page",
      state: "open",
      author: "demo-dev",
      createdAt: "2026-11-30T10:00:00Z",
      updatedAt: "2026-12-01T09:00:00Z",
      link: "https://github.com/demo-org/demo/pull/7",
      labels: [],
      body: "Demo: makes the login page load faster. Fixes #5.",
      commentCount: 2,
      comments: [
        { author: "demo-user", createdAt: "2026-11-30T11:00:00Z", body: "Demo: thanks!" },
        { author: "demo-dev", createdAt: "2026-12-01T09:00:00Z", body: "Demo: the tests fail, looking." },
      ],
      draft: false,
      merged: false,
      head: "demo-fix-login",
      base: "main",
      reviews: [{ author: "demo-reviewer", state: "changes_requested", submittedAt: "2026-12-01T08:00:00Z", body: "Demo: please add a test." }],
      checks: DEMO_CHECKS,
      changedFiles: 1,
      files: ["src/login.ts"],
    },
    {
      repo: "demo-org/demo",
      number: 5,
      kind: "issue",
      title: "Demo: the login page is slow",
      state: "open",
      author: "demo-user",
      createdAt: "2026-11-29T09:00:00Z",
      updatedAt: "2026-11-30T09:00:00Z",
      link: "https://github.com/demo-org/demo/issues/5",
      labels: ["bug"],
      body: "Demo: the login page takes ten seconds to load.",
      commentCount: 1,
      comments: [{ author: "demo-dev", createdAt: "2026-11-30T09:00:00Z", body: "Demo: I'll look at it." }],
    },
  ];
}

/** The demo's issues and pull requests (demoGitHubItems), searched and read in memory. */
export function demoGitHub(): GitHubConnector {
  const items = demoGitHubItems();
  return new InMemoryGitHub(items.map(hitOfItem), {
    items,
    files: [
      { kind: "folder", repo: "demo-org/demo", path: "", entries: [{ name: "README.md", path: "README.md", type: "file", size: 34 }], truncated: false },
      { kind: "file", repo: "demo-org/demo", path: "README.md", size: 34, text: "# Demo\n\nA made-up repo for demos.\n", truncated: false, link: "https://github.com/demo-org/demo/blob/main/README.md" },
    ],
    ci: [{ repo: "demo-org/demo", target: "PR #7", sha: "d".repeat(40), result: "failure", checkRuns: DEMO_CHECKS, workflowRuns: DEMO_CHECKS, statuses: NO_STATUSES }],
  });
}

const NO_STATUSES: GitHubCiTally = { result: "none", total: 0, passed: 0, failed: 0, pending: 0, failures: [] };

const DEMO_CHECKS: GitHubCiTally = {
  result: "failure",
  total: 2,
  passed: 1,
  failed: 1,
  pending: 0,
  failures: [{ name: "Demo: test", conclusion: "failure", link: "https://github.com/demo-org/demo/actions/runs/1" }],
};
