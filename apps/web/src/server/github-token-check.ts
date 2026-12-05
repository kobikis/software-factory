import {
  GITHUB_READ_PERMISSIONS,
  type GitHubBeyondPermission,
  type GitHubNotificationsTokenProblem,
  type GitHubReadPermission,
  type GitHubTokenProblem,
} from "@software-factory/foreman";

/**
 * The GitHub card's check of a pasted token (README "GitHub for the
 * Assistant"): whose it is, which repos it reaches, what it can read, and
 * whether it can do more than the Assistant needs. Nothing it learns is
 * secret; the token itself goes only to GitHub, in the authorization header.
 */

/** One request to GitHub's REST API, as the check makes it. */
export interface GitHubApiRequest {
  readonly method: "GET" | "PUT" | "POST";
  /** Under the API's root, e.g. `/user`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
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
  readonly permissions: readonly GitHubReadPermission[];
  /** What the card asks for that the token can't read, if anything. */
  readonly missing?: readonly GitHubReadPermission[];
}

export type GitHubTokenCheck = { readonly ok: true; readonly grant: GitHubGrant } | { readonly ok: false; readonly refusal: GitHubTokenProblem };

const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 10_000;
/** The repos shown on the card. */
const SHOWN_REPOS = 20;
/** A file the write probe names; its body lacks every required field, so GitHub writes nothing. */
const PROBE_FILE = ".software-factory-permission-check";

/** GitHub's REST API itself, or the test-only fake's address when the factory runs with it. No redirects are followed. */
export function githubApi(base: string = GITHUB_API, fetchFn: typeof fetch = fetch): GitHubApi {
  return async ({ method, path, query, body }, token) => {
    const url = new URL(`${base.replace(/\/$/, "")}${path}`);
    if (query) url.search = new URLSearchParams(query).toString();
    const response = await fetchFn(url, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "software-factory",
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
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

/** What each read permission's probe reads on the first repo the token reaches. */
const READ_PROBES: Readonly<Record<GitHubReadPermission, string>> = {
  metadata: "",
  issues: "/issues",
  pulls: "/pulls",
  contents: "/contents/",
  actions: "/actions/runs",
};

/**
 * Checks a token with GitHub: `GET /user` for whose it is (and, for a
 * classic token, its scopes), `GET /user/repos` for what it reaches, a read
 * per permission on the first repo, and two writes with bodies GitHub must
 * refuse (a file without content, a deploy key without a key), whose answer
 * says only whether the token holds that permission: 422 when it does, 403
 * when it doesn't. A classic token is refused unsent.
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
    const repos = listed.body.flatMap((repo: { full_name?: unknown }) => (typeof repo?.full_name === "string" ? [repo.full_name] : []));
    if (repos.length === 0) return refuse({ problem: "no-repos" });
    const probed = `/repos/${repos[0]}`;

    const permissions: GitHubReadPermission[] = [];
    for (const permission of GITHUB_READ_PERMISSIONS) {
      const read = await api({ method: "GET", path: `${probed}${READ_PROBES[permission]}`, ...(permission !== "metadata" && { query: { per_page: "1" } }) }, token);
      if (read.status >= 500) return refuse({ problem: "unreachable" });
      if (read.status === 200) permissions.push(permission);
    }

    const beyond: GitHubBeyondPermission[] = [];
    const contentsWrite = await api({ method: "PUT", path: `${probed}/contents/${PROBE_FILE}`, body: {} }, token);
    if (contentsWrite.status === 422) beyond.push("contents:write");
    const administrationWrite = await api({ method: "POST", path: `${probed}/keys`, body: {} }, token);
    if (administrationWrite.status === 422) beyond.push("administration:write");
    if (beyond.length > 0) return refuse({ problem: "beyond", beyond });

    const missing = GITHUB_READ_PERMISSIONS.filter((permission) => !permissions.includes(permission));
    return {
      ok: true,
      grant: { login, repos: repos.slice(0, SHOWN_REPOS), repoCount: repos.length, permissions, ...(missing.length > 0 && { missing }) },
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
    const scopes = user.oauthScopes
      .split(",")
      .map((scope) => scope.trim())
      .filter((scope) => scope !== "");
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
