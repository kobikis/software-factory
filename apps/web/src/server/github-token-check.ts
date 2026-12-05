import { githubOAuthScopes, githubRequestHeaders } from "@software-factory/assistant";
import {
  GITHUB_CHECKED_PERMISSIONS,
  type GitHubCheckedPermission,
  type GitHubNotificationsTokenProblem,
  type GitHubTokenProblem,
} from "@software-factory/foreman";

/**
 * The GitHub card's check of a pasted token (README "GitHub for the
 * Assistant"): whose it is, which repos it reaches and what it can read. It
 * only reads: it never tries a write to learn whether the token could, so
 * the card asks the owner to give no more than the permissions it lists.
 * Nothing it learns is secret; the token itself goes only to GitHub, in the
 * authorization header.
 */

/** One request to GitHub's REST API, as the check makes it: a read. */
export interface GitHubApiRequest {
  readonly method: "GET";
  /** Under the API's root, e.g. `/user`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
}

/** GitHub's answer: the status, a classic token's scopes header, and the JSON body. */
export interface GitHubApiAnswer {
  readonly status: number;
  /** `X-OAuth-Scopes`: GitHub sends it for a classic token only. */
  readonly oauthScopes?: string;
  readonly body: unknown;
}

/** GitHub's REST API, with a token. `fakeGitHubApi` stands in for it in the tests. */
export type GitHubApi = (request: GitHubApiRequest, token: string) => Promise<GitHubApiAnswer>;

/** What the check found: none of it secret. */
export interface GitHubGrant {
  readonly login: string;
  /** Up to 20 repos, as `owner/name`. */
  readonly repos: readonly string[];
  readonly repoCount: number;
  /** GitHub listed a full page of repos, so the token may reach more than `repoCount`. */
  readonly moreRepos?: true;
  readonly permissions: readonly GitHubCheckedPermission[];
  /** What the card asks for that the token can't read, if anything. */
  readonly missing?: readonly GitHubCheckedPermission[];
  /** The repo the reads were tried on: a private one when the token reaches one. */
  readonly checkedOn: string;
  /** It is public, where anyone reads issues and pull requests: those two reads prove nothing. */
  readonly checkedOnPublic?: true;
  /** It has no commits yet: Contents (and commit statuses) had nothing to read, and count as readable. */
  readonly emptyRepo?: true;
}

export type GitHubTokenCheck = { readonly ok: true; readonly grant: GitHubGrant } | { readonly ok: false; readonly refusal: GitHubTokenProblem };

const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 10_000;
/** The repos shown on the card. */
const SHOWN_REPOS = 20;
/** The most repos GitHub lists at once: a full page may mean more. */
const REPOS_PAGE = 100;

/** GitHub's REST API itself, or the test-only fake's address when the factory runs with it. No redirects are followed. */
export function githubApi(base: string = GITHUB_API, fetchFn: typeof fetch = fetch): GitHubApi {
  return async ({ method, path, query }, token) => {
    const url = new URL(`${base.replace(/\/$/, "")}${path}`);
    if (query) url.search = new URLSearchParams(query).toString();
    const response = await fetchFn(url, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: githubRequestHeaders(token, "software-factory"),
    });
    const scopes = response.headers.get("x-oauth-scopes");
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = undefined;
    }
    return { status: response.status, ...(scopes !== null && { oauthScopes: scopes }), body: parsed };
  };
}

/** GitHub's fine-grained personal access tokens; `ghp_` is a classic one. Anything else (OAuth, app or refresh tokens) isn't for the card. */
const FINE_GRAINED = /^github_pat_[A-Za-z0-9_]{1,250}$/;
const CLASSIC = /^ghp_[A-Za-z0-9]{1,250}$/;

/** What each permission's read asks of the checked repo; commit statuses are read at its default branch. */
const READ_PROBES: Readonly<Record<Exclude<GitHubCheckedPermission, "statuses">, string>> = {
  metadata: "",
  issues: "/issues",
  pulls: "/pulls",
  contents: "/contents/",
  actions: "/actions/runs",
};

/** GitHub's answer to Contents on a repo with no commits. */
const EMPTY_REPO_MESSAGE = "This repository is empty.";

/**
 * Checks a token with GitHub, by reading only: `GET /user` for whose it is
 * (and, for a classic token, its scopes), `GET /user/repos` for what it
 * reaches, and a read per asked permission on one repo, a private one when
 * it reaches one (on a public repo anyone reads issues and pull requests, so
 * those reads would prove nothing). A repo with no commits answers Contents
 * with a 404, counted as readable. Write on Issues and Pull requests is
 * never tried. A classic token is refused unsent.
 */
export async function checkGitHubToken(api: GitHubApi, token: string): Promise<GitHubTokenCheck> {
  const refuse = (refusal: GitHubTokenProblem): GitHubTokenCheck => ({ ok: false, refusal });
  if (CLASSIC.test(token)) return refuse({ problem: "classic" });
  if (!FINE_GRAINED.test(token)) return refuse({ problem: "not-a-token" });
  try {
    const user = await api({ method: "GET", path: "/user" }, token);
    if (user.status === 401) return refuse({ problem: "refused" });
    if (user.status !== 200) return refuse({ problem: "unreachable" });
    if (user.oauthScopes !== undefined) return refuse({ problem: "classic" });
    const login = (user.body as { login?: unknown } | undefined)?.login;
    if (typeof login !== "string") return refuse({ problem: "unreachable" });

    const listed = await api({ method: "GET", path: "/user/repos", query: { per_page: "100", sort: "pushed" } }, token);
    if (listed.status === 401) return refuse({ problem: "refused" });
    if (listed.status !== 200 || !Array.isArray(listed.body)) return refuse({ problem: "unreachable" });
    const found = (listed.body as { full_name?: unknown; private?: unknown }[]).flatMap((repo) =>
      typeof repo?.full_name === "string" ? [{ name: repo.full_name, private: repo.private === true }] : [],
    );
    if (found.length === 0) return refuse({ problem: "no-repos" });
    const repos = found.map((repo) => repo.name);
    const checked = found.find((repo) => repo.private) ?? found[0]!;
    const probed = `/repos/${checked.name}`;

    const permissions: GitHubCheckedPermission[] = [];
    let defaultBranch = "HEAD";
    let emptyRepo = false;
    for (const permission of GITHUB_CHECKED_PERMISSIONS) {
      const path = permission === "statuses" ? `${probed}/commits/${encodeURIComponent(defaultBranch)}/status` : `${probed}${READ_PROBES[permission]}`;
      const read = await api({ method: "GET", path, ...(permission !== "metadata" && { query: { per_page: "1" } }) }, token);
      if (read.status >= 500) return refuse({ problem: "unreachable" });
      const message = (read.body as { message?: unknown } | undefined)?.message;
      if (permission === "metadata") {
        const branch = (read.body as { default_branch?: unknown } | undefined)?.default_branch;
        if (typeof branch === "string" && branch !== "") defaultBranch = branch;
      }
      // A repo with no commits: Contents answers 404 saying so, and a commit status has no commit to be on (409).
      if ((permission === "contents" && read.status === 404 && message === EMPTY_REPO_MESSAGE) || (permission === "statuses" && read.status === 409)) {
        emptyRepo = true;
        permissions.push(permission);
      } else if (read.status === 200) permissions.push(permission);
    }

    const missing = GITHUB_CHECKED_PERMISSIONS.filter((permission) => !permissions.includes(permission));
    return {
      ok: true,
      grant: {
        login,
        repos: repos.slice(0, SHOWN_REPOS),
        repoCount: repos.length,
        ...(listed.body.length >= REPOS_PAGE && { moreRepos: true as const }),
        permissions,
        ...(missing.length > 0 && { missing }),
        checkedOn: checked.name,
        ...(!checked.private && { checkedOnPublic: true as const }),
        ...(emptyRepo && { emptyRepo: true as const }),
      },
    };
  } catch {
    return refuse({ problem: "unreachable" });
  }
}

export type GitHubNotificationsTokenCheck = { readonly ok: true; readonly login: string } | { readonly ok: false; readonly refusal: GitHubNotificationsTokenProblem };

/**
 * Checks the card's optional notifications token with GitHub: `GET /user`
 * for whose it is and its scopes (GitHub names a classic token's scopes on
 * every answer), which must be `notifications` alone, then one notification
 * to see it reads them. A fine-grained token is refused unsent: GitHub's
 * notifications API takes classic tokens only.
 */
export async function checkGitHubNotificationsToken(api: GitHubApi, token: string): Promise<GitHubNotificationsTokenCheck> {
  const refuse = (refusal: GitHubNotificationsTokenProblem): GitHubNotificationsTokenCheck => ({ ok: false, refusal });
  if (FINE_GRAINED.test(token)) return refuse({ problem: "fine-grained" });
  if (!CLASSIC.test(token)) return refuse({ problem: "not-a-token" });
  try {
    const user = await api({ method: "GET", path: "/user" }, token);
    if (user.status === 401) return refuse({ problem: "refused" });
    if (user.status !== 200) return refuse({ problem: "unreachable" });
    if (user.oauthScopes === undefined) return refuse({ problem: "fine-grained" });
    const login = (user.body as { login?: unknown } | undefined)?.login;
    if (typeof login !== "string") return refuse({ problem: "unreachable" });
    const scopes = githubOAuthScopes(user.oauthScopes);
    const beyond = scopes.filter((scope) => scope !== "notifications");
    if (beyond.length > 0) return refuse({ problem: "beyond", scopes: beyond });
    if (!scopes.includes("notifications")) return refuse({ problem: "no-notifications" });

    const read = await api({ method: "GET", path: "/notifications", query: { per_page: "1" } }, token);
    if (read.status === 401) return refuse({ problem: "refused" });
    if (read.status === 403 || read.status === 404) return refuse({ problem: "no-notifications" });
    if (read.status !== 200) return refuse({ problem: "unreachable" });
    return { ok: true, login };
  } catch {
    return refuse({ problem: "unreachable" });
  }
}
