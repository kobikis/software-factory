/**
 * The Assistant's connector to GitHub (README "GitHub for the Assistant"):
 * read-only by construction (ADR-0004). This interface has no way to write
 * anything: no comment, no issue, no label, no merge. The real connector
 * reaches GitHub only through the Assistant gateway, which holds the
 * Assistant's own token (never the factory's) and forwards only GETs on its
 * allow-list (github-gateway-connector.ts).
 */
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

export interface GitHubConnector {
  /** Issues and pull requests matching the query, most recently updated first. */
  search(query: GitHubSearchQuery): Promise<readonly GitHubIssueHit[]>;
}

export const DEFAULT_GITHUB_LIMIT = 20;

/** Where the owner can connect GitHub for the Assistant. */
export const CONNECT_GITHUB_HINT = "The owner can connect GitHub for the Assistant on the factory's Connections page (Settings → Connections).";

/** No GitHub token: every lookup says GitHub isn't connected. */
export const NO_GITHUB: GitHubConnector = {
  search: async () => {
    throw new NotConnectedError("GitHub isn't connected, so I can't search issues and pull requests.", CONNECT_GITHUB_HINT);
  },
};

/** Whether the search text already says issue or PR (`is:issue`, `is:pr`, `type:pr`…). */
export function namesKind(text: string): boolean {
  return /(^|\s)(is|type):(issue|pr|pull-request)\b/i.test(text);
}

/** A query's words and qualifiers, as one GitHub search string, with its kind and state when given. */
export function searchText(query: GitHubSearchQuery, kind?: "issue" | "pr"): string {
  return [query.text.trim(), kind !== undefined && `is:${kind}`, query.state !== undefined && `is:${query.state}`].filter(Boolean).join(" ");
}

/** Issues and pull requests in memory, searched the way GitHub would (the qualifiers the Assistant uses), for tests and the demo. */
export class InMemoryGitHub implements GitHubConnector {
  readonly #issues: readonly GitHubIssueHit[];
  constructor(issues: readonly GitHubIssueHit[] = []) {
    this.#issues = structuredClone(issues);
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

/** A few made-up issues and pull requests on `demo-org/demo`, for trying the Assistant without a GitHub token. */
export function demoGitHub(): GitHubConnector {
  return new InMemoryGitHub([
    {
      repo: "demo-org/demo",
      number: 7,
      kind: "pr",
      title: "Demo: fix the login page",
      state: "open",
      author: "demo-dev",
      updatedAt: "2026-12-01T09:00:00Z",
      link: "https://github.com/demo-org/demo/pull/7",
      labels: [],
      comments: 2,
    },
    {
      repo: "demo-org/demo",
      number: 5,
      kind: "issue",
      title: "Demo: the login page is slow",
      state: "open",
      author: "demo-user",
      updatedAt: "2026-11-30T09:00:00Z",
      link: "https://github.com/demo-org/demo/issues/5",
      labels: ["bug"],
      comments: 1,
    },
  ]);
}
