/**
 * A fake GitHub for tests (README "GitHub for the Assistant"): the parts of
 * GitHub's REST API that the GitHub card's token check and the Assistant's
 * GitHub lookups use, so no test reaches GitHub. The end-to-end tests serve
 * it from the factory's own test-only route (`FACTORY_FAKE_GITHUB_ASSISTANT=1`);
 * unit tests start it on loopback with `startFakeGitHub`.
 *
 * It knows tokens by their shape, so a test can make up a fresh one (and
 * plant it) without registering it first:
 * - `github_pat_…`: a fine-grained token of `octo-owner`, reaching
 *   FAKE_GITHUB_REPOS with exactly the permissions the card asks for, unless
 *   it contains `refused` (GitHub refuses it), `admin` (it can also
 *   administer the repos), `contentswrite` (it can also write their files),
 *   `noactions` (it can't read Actions) or `readonly` (it can't write
 *   Issues, so an approved comment or issue is refused);
 * - `ghp_…`: a classic token, with scope `repo`, or only `notifications`
 *   when it contains `notifications`;
 * - anything else is refused.
 * It keeps each request's method and path (never a token), so a test can see
 * what reached it, and each comment and issue it took (`writes()`), which it
 * answers with a link as GitHub would.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** Whose tokens the fake's are. */
export const FAKE_GITHUB_LOGIN = "octo-owner";
/** The repos a fine-grained fake token reaches. */
export const FAKE_GITHUB_REPOS = ["octo-org/widgets", "octo-org/gadgets"] as const;

interface FakeIssue {
  readonly repo: string;
  readonly number: number;
  readonly kind: "issue" | "pr";
  readonly title: string;
  readonly state: "open" | "closed";
  readonly author: string;
  readonly updatedAt: string;
  readonly labels: readonly string[];
  readonly comments: number;
  readonly draft?: boolean;
}

/** The fake's issues and pull requests. */
export const FAKE_GITHUB_ISSUES: readonly FakeIssue[] = [
  { repo: "octo-org/widgets", number: 12, kind: "issue", title: "Widgets crash on empty input", state: "open", author: "dana", updatedAt: "2026-12-04T09:00:00Z", labels: ["bug"], comments: 3 },
  { repo: "octo-org/widgets", number: 14, kind: "pr", title: "Fix the crash on empty input", state: "open", author: "sam", updatedAt: "2026-12-05T08:30:00Z", labels: [], comments: 1 },
  { repo: "octo-org/widgets", number: 15, kind: "pr", title: "Add a dark theme", state: "open", author: "lee", updatedAt: "2026-12-03T16:00:00Z", labels: ["ui"], comments: 0, draft: true },
  { repo: "octo-org/widgets", number: 9, kind: "pr", title: "Speed up the widget list", state: "closed", author: "sam", updatedAt: "2026-11-20T10:00:00Z", labels: [], comments: 4 },
  { repo: "octo-org/gadgets", number: 3, kind: "issue", title: "Gadget docs are out of date", state: "open", author: "dana", updatedAt: "2026-12-01T12:00:00Z", labels: ["docs"], comments: 0 },
];

/** A request as the fake sees it. */
export interface FakeGitHubRequest {
  readonly method: string;
  /** The path under the API's root, e.g. `/search/issues`. */
  readonly path: string;
  readonly query: URLSearchParams;
  /** The `authorization` header, as sent. */
  readonly authorization: string | null;
  /** A write's JSON body, parsed. */
  readonly body?: unknown;
}

/** A write the fake took: a comment or a new issue, with the body it was sent. */
export interface FakeGitHubWrite {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/** What the fake answers: a status, headers and a JSON body. */
export interface FakeGitHubAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

interface FakeToken {
  readonly kind: "fine-grained" | "classic";
  readonly scopes?: readonly string[];
  readonly can: (permission: FakePermission) => boolean;
}

type FakePermission = "metadata" | "issues" | "pulls" | "contents" | "actions" | "issues-write" | "contents-write" | "administration-write";

const ASKED: readonly FakePermission[] = ["metadata", "issues", "pulls", "contents", "actions"];

function tokenOf(authorization: string | null): FakeToken | undefined {
  const token = /^(?:Bearer|token) (\S+)$/i.exec(authorization ?? "")?.[1];
  if (token === undefined || token.includes("refused")) return undefined;
  if (token.startsWith("github_pat_")) {
    const granted = new Set<FakePermission>(ASKED.filter((permission) => !(permission === "actions" && token.includes("noactions"))));
    if (!token.includes("readonly")) granted.add("issues-write");
    if (token.includes("admin")) granted.add("administration-write");
    if (token.includes("contentswrite")) granted.add("contents-write");
    return { kind: "fine-grained", can: (permission) => granted.has(permission) };
  }
  if (token.startsWith("ghp_")) {
    const scopes = token.includes("notifications") ? ["notifications"] : ["repo"];
    return { kind: "classic", scopes, can: (permission) => scopes.includes("repo") || permission === "metadata" };
  }
  return undefined;
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const API = "https://api.github.com";

function answer(status: number, body: unknown, headers: Record<string, string> = {}): FakeGitHubAnswer {
  return { status, headers: { ...JSON_HEADERS, ...headers }, body };
}

const notAccessible = () => answer(403, { message: "Resource not accessible by personal access token" });
const notFound = () => answer(404, { message: "Not Found" });

/** GitHub's issue search over the fake's issues, as far as the factory uses it. */
function search(q: string, perPage: number): FakeGitHubAnswer {
  const words = q.split(/\s+/).filter((word) => word !== "");
  const qualifier = (name: string) => words.filter((word) => word.toLowerCase().startsWith(`${name}:`)).map((word) => word.slice(name.length + 1).toLowerCase());
  const kinds = [...qualifier("is"), ...qualifier("type")].flatMap((value) =>
    value === "pr" || value === "pull-request" ? ["pr"] : value === "issue" ? ["issue"] : [],
  );
  if (kinds.length === 0) return answer(422, { message: "Query must include 'is:issue' or 'is:pull-request'" });
  const states = [...qualifier("is"), ...qualifier("state")].filter((value) => value === "open" || value === "closed");
  const repos = qualifier("repo");
  const authors = qualifier("author");
  const text = words.filter((word) => !/^[a-z-]+:/i.test(word)).map((word) => word.toLowerCase());
  const items = FAKE_GITHUB_ISSUES.filter(
    (issue) =>
      kinds.includes(issue.kind) &&
      (states.length === 0 || states.includes(issue.state)) &&
      (repos.length === 0 || repos.includes(issue.repo)) &&
      (authors.length === 0 || authors.includes(issue.author)) &&
      text.every((word) => issue.title.toLowerCase().includes(word)),
  )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, perPage)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      state: issue.state,
      html_url: `https://github.com/${issue.repo}/${issue.kind === "pr" ? "pull" : "issues"}/${issue.number}`,
      repository_url: `${API}/repos/${issue.repo}`,
      user: { login: issue.author },
      updated_at: issue.updatedAt,
      labels: issue.labels.map((name) => ({ name })),
      comments: issue.comments,
      body: `The body of ${issue.title}.`,
      ...(issue.kind === "pr" && { pull_request: { html_url: `https://github.com/${issue.repo}/pull/${issue.number}` }, draft: issue.draft ?? false }),
    }));
  return answer(200, { total_count: items.length, incomplete_results: false, items });
}

export class FakeGitHub {
  readonly #requests: { method: string; path: string }[] = [];
  readonly #writes: FakeGitHubWrite[] = [];

  /** Every request's method and path, in order: never a token or a query. */
  requests(): readonly { method: string; path: string }[] {
    return [...this.#requests];
  }

  /** Every comment and issue it took, in order, with the body it was sent. */
  writes(): readonly FakeGitHubWrite[] {
    return [...this.#writes];
  }

  /** A comment on issue or PR `number`, or a new issue when there's none, as GitHub would take it. */
  #write(request: FakeGitHubRequest, repo: string, number: number | undefined, token: FakeToken): FakeGitHubAnswer {
    if (!token.can("issues-write")) return notAccessible();
    const fields = (typeof request.body === "object" && request.body !== null ? request.body : {}) as { title?: unknown; body?: unknown };
    if (number !== undefined) {
      const issue = FAKE_GITHUB_ISSUES.find((candidate) => candidate.repo === repo && candidate.number === number);
      if (issue === undefined) return notFound();
      if (typeof fields.body !== "string" || fields.body === "") return answer(422, { message: "Validation Failed" });
      this.#writes.push({ method: request.method, path: request.path, body: request.body });
      const id = this.#writes.length;
      return answer(201, { id, body: fields.body, html_url: `https://github.com/${repo}/${issue.kind === "pr" ? "pull" : "issues"}/${number}#issuecomment-${id}` });
    }
    if (typeof fields.title !== "string" || fields.title === "") return answer(422, { message: "Validation Failed" });
    this.#writes.push({ method: request.method, path: request.path, body: request.body });
    const taken = [...FAKE_GITHUB_ISSUES.filter((issue) => issue.repo === repo).map((issue) => issue.number), 0];
    const created = Math.max(...taken) + this.#writes.filter((write) => write.path === request.path).length;
    return answer(201, { number: created, title: fields.title, html_url: `https://github.com/${repo}/issues/${created}` });
  }

  /** Answers one request as GitHub would. */
  handle(request: FakeGitHubRequest): FakeGitHubAnswer {
    this.#requests.push({ method: request.method, path: request.path });
    const token = tokenOf(request.authorization);
    if (token === undefined) return answer(401, { message: "Bad credentials" });
    const scopes = token.kind === "classic" ? { "x-oauth-scopes": token.scopes!.join(", ") } : {};
    const { method, path } = request;
    if (method === "GET" && path === "/user") return answer(200, { login: FAKE_GITHUB_LOGIN, type: "User" }, scopes);
    if (token.kind === "classic" && !token.scopes!.includes("repo")) return notFound();
    if (method === "GET" && path === "/user/repos") {
      return answer(200, FAKE_GITHUB_REPOS.map((full_name) => ({ full_name, private: true })), scopes);
    }
    if (method === "GET" && path === "/search/issues") return search(request.query.get("q") ?? "", Number(request.query.get("per_page") ?? 30) || 30);
    const repo = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
    if (repo === null || !(FAKE_GITHUB_REPOS as readonly string[]).includes(repo[1]!)) return notFound();
    const rest = repo[2] ?? "";
    const allowed = (permission: FakePermission, body: unknown) => (token.can(permission) ? answer(200, body, scopes) : notAccessible());
    if (method === "GET" && rest === "") return allowed("metadata", { full_name: repo[1], private: true });
    if (method === "GET" && rest === "/issues") return allowed("issues", []);
    if (method === "GET" && rest === "/pulls") return allowed("pulls", []);
    if (method === "GET" && (rest === "/contents" || rest === "/contents/")) return allowed("contents", []);
    if (method === "GET" && rest === "/actions/runs") return allowed("actions", { total_count: 0, workflow_runs: [] });
    // An approved comment on an issue or PR, or a new issue (ADR-0015): kept, and answered with its link.
    const comment = /^\/issues\/(\d+)\/comments$/.exec(rest);
    if (method === "POST" && (comment !== null || rest === "/issues")) return this.#write(request, repo[1]!, comment === null ? undefined : Number(comment[1]), token);
    // A write with a body missing its required fields: GitHub checks the permission first, then refuses the body, so nothing is written.
    if (method === "PUT" && rest.startsWith("/contents/")) return token.can("contents-write") ? answer(422, { message: "Invalid request." }) : notAccessible();
    if (method === "POST" && rest === "/keys") return token.can("administration-write") ? answer(422, { message: "Invalid request." }) : notAccessible();
    return notFound();
  }
}

export interface RunningFakeGitHub {
  /** Its API's root, e.g. http://127.0.0.1:54321. */
  readonly url: string;
  readonly github: FakeGitHub;
  close(): Promise<void>;
}

/** Serves a fake GitHub on loopback, for tests that go through the Assistant gateway. */
export async function startFakeGitHub(github = new FakeGitHub()): Promise<RunningFakeGitHub> {
  const server: Server = createServer((incoming, outgoing) => {
    let text = "";
    incoming.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    incoming.on("end", () => {
      const url = new URL(incoming.url ?? "/", "http://fake-github.invalid");
      let sent: unknown;
      try {
        sent = text === "" ? undefined : JSON.parse(text);
      } catch {
        sent = undefined;
      }
      const { status, headers, body } = github.handle({
        method: incoming.method ?? "GET",
        path: url.pathname,
        query: url.searchParams,
        authorization: incoming.headers.authorization ?? null,
        ...(sent !== undefined && { body: sent }),
      });
      outgoing.writeHead(status, headers).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    github,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
