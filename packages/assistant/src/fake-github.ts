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
 *   `noactions` (it can't read Actions), `nochecks` (it can't read check
 *   runs), `nostatuses` (it can't read commit statuses), `readonly` (it
 *   can't write Issues, so an approved comment or issue is refused),
 *   `publicfirst` (the first repo it reaches is public, where Issues and
 *   Pull requests read without the permission), `allpublic` (every repo it
 *   reaches is public) or `emptyrepos` (its repos have no commits yet, so
 *   Contents answers 404);
 * - `ghp_…`: a classic token, with scope `repo`, or only `notifications`
 *   when it contains `notifications`; either reads the notifications
 *   (FAKE_GITHUB_NOTIFICATIONS), which a fine-grained token can't;
 * - anything else is refused.
 * Beyond search, it has each issue's and PR's body, comments and reviews
 * (FAKE_GITHUB_THREADS), branches with check runs and workflow runs
 * (FAKE_GITHUB_BRANCHES, FAKE_GITHUB_CI), and files at two refs
 * (FAKE_GITHUB_FILES), for github_read, github_file and github_ci.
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

/** A comment, or a review, as the fake keeps it. */
interface FakeComment {
  readonly author: string;
  readonly createdAt: string;
  readonly body: string;
}

interface FakeReview extends FakeComment {
  readonly state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";
}

/** What an issue or PR says beyond search: its body and comments, and a PR's branch, merge and reviews. */
interface FakeThread {
  readonly body: string;
  readonly createdAt: string;
  /** As many as its `comments` in FAKE_GITHUB_ISSUES, oldest first. */
  readonly comments: readonly FakeComment[];
  readonly reviews?: readonly FakeReview[];
  readonly head?: string;
  readonly base?: string;
  readonly merged?: boolean;
  /** A PR's changed files, by name. */
  readonly files?: readonly string[];
}

/** The fake's issue and PR threads, by `owner/name#number`. */
export const FAKE_GITHUB_THREADS: Readonly<Record<string, FakeThread>> = {
  "octo-org/widgets#12": {
    body: 'Calling widget("") throws a TypeError.',
    createdAt: "2026-12-01T08:00:00Z",
    comments: [
      { author: "sam", createdAt: "2026-12-02T09:00:00Z", body: "I can reproduce it on main." },
      { author: "dana", createdAt: "2026-12-03T09:00:00Z", body: "It started after the list rewrite." },
      { author: "sam", createdAt: "2026-12-04T09:00:00Z", body: "Fix in #14." },
    ],
  },
  "octo-org/widgets#14": {
    body: "Returns an empty widget for empty input. Fixes #12.",
    createdAt: "2026-12-04T10:00:00Z",
    comments: [{ author: "dana", createdAt: "2026-12-04T11:00:00Z", body: "Thanks! The tests fail though." }],
    reviews: [
      { author: "lee", state: "CHANGES_REQUESTED", createdAt: "2026-12-04T12:00:00Z", body: "Please add a test for whitespace." },
      { author: "dana", state: "COMMENTED", createdAt: "2026-12-05T08:00:00Z", body: "" },
    ],
    head: "fix-empty-input",
    base: "main",
    files: ["src/index.ts", "test/index.test.ts"],
  },
  "octo-org/widgets#15": { body: "A dark theme for the widget list.", createdAt: "2026-12-03T15:00:00Z", comments: [], head: "dark-theme", base: "main" },
  "octo-org/widgets#9": {
    body: "Renders the list lazily.",
    createdAt: "2026-11-10T10:00:00Z",
    comments: [1, 2, 3, 4].map((n) => ({ author: "lee", createdAt: `2026-11-1${n}T10:00:00Z`, body: `Looks good, round ${n}.` })),
    reviews: [{ author: "lee", state: "APPROVED", createdAt: "2026-11-19T10:00:00Z", body: "Ship it." }],
    head: "faster-list",
    base: "main",
    merged: true,
  },
  "octo-org/gadgets#3": { body: "The install steps name an old version.", createdAt: "2026-12-01T11:00:00Z", comments: [] },
};

const sha = (digit: string) => digit.repeat(40);

/** Each repo's branches and the commit each is at; the first is the default branch. */
export const FAKE_GITHUB_BRANCHES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "octo-org/widgets": { main: sha("1"), "fix-empty-input": sha("2"), "dark-theme": sha("3"), "faster-list": sha("4") },
  "octo-org/gadgets": { main: sha("5") },
};

interface FakeRun {
  readonly id: number;
  readonly name: string;
  readonly status: "queued" | "in_progress" | "completed";
  readonly conclusion: "success" | "failure" | "cancelled" | "skipped" | "timed_out" | null;
}

/** A commit status, as a service that makes no check runs reports it. */
interface FakeStatus {
  readonly context: string;
  readonly state: "pending" | "success" | "failure" | "error";
  readonly targetUrl: string;
}

/** Each commit's check runs, workflow runs and commit statuses, by its SHA; a commit not here has none. */
export const FAKE_GITHUB_CI: Readonly<
  Record<string, { readonly checkRuns: readonly FakeRun[]; readonly workflowRuns: readonly FakeRun[]; readonly statuses?: readonly FakeStatus[] }>
> = {
  [sha("1")]: {
    checkRuns: [
      { id: 101, name: "build", status: "completed", conclusion: "success" },
      { id: 102, name: "test", status: "completed", conclusion: "success" },
    ],
    workflowRuns: [{ id: 901, name: "CI", status: "completed", conclusion: "success" }],
    statuses: [{ context: "deploy/preview", state: "success", targetUrl: "https://ci.example.com/preview/1" }],
  },
  [sha("2")]: {
    checkRuns: [
      { id: 201, name: "build", status: "completed", conclusion: "success" },
      { id: 202, name: "test", status: "completed", conclusion: "failure" },
      { id: 203, name: "lint", status: "completed", conclusion: "timed_out" },
      { id: 204, name: "docs", status: "completed", conclusion: "skipped" },
    ],
    workflowRuns: [
      { id: 902, name: "CI", status: "completed", conclusion: "failure" },
      { id: 903, name: "Docs", status: "completed", conclusion: "skipped" },
    ],
    statuses: [
      { context: "ci/coverage", state: "error", targetUrl: "https://ci.example.com/coverage/2" },
      { context: "deploy/preview", state: "success", targetUrl: "https://ci.example.com/preview/2" },
    ],
  },
  [sha("3")]: {
    checkRuns: [
      { id: 301, name: "build", status: "completed", conclusion: "success" },
      { id: 302, name: "test", status: "in_progress", conclusion: null },
    ],
    workflowRuns: [{ id: 904, name: "CI", status: "in_progress", conclusion: null }],
    statuses: [{ context: "ci/coverage", state: "pending", targetUrl: "https://ci.example.com/coverage/3" }],
  },
};

/** A file the fake serves: text, raw bytes, or too large for GitHub to inline (more than 1 MB). */
type FakeFile = string | Uint8Array | { readonly tooLarge: number };

/** Each repo's files on its default branch, by path, and what differs at another ref. */
export const FAKE_GITHUB_FILES: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, FakeFile>>>>>> = {
  "octo-org/widgets": {
    main: {
      "README.md": "# Widgets\n\nSmall widgets for big jobs.\n",
      "src/index.ts": 'export function widget(input: string) {\n  return input.trim().split(",")[0]!;\n}\n',
      "src/widget list.ts": "export const list = [];\n",
      "assets/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
      "docs/notes.txt": "note\n".repeat(30_000),
      "docs/huge.log": { tooLarge: 5_000_000 },
    },
    "fix-empty-input": {
      "src/index.ts": 'export function widget(input: string) {\n  if (input === "") return "";\n  return input.trim().split(",")[0]!;\n}\n',
    },
  },
  "octo-org/gadgets": { main: { "README.md": "# Gadgets\n" } },
};

interface FakeNotification {
  readonly id: string;
  /** GitHub's reason: `review_requested`, `mention`, `team_mention`, `subscribed`… */
  readonly reason: string;
  readonly repo: string;
  readonly number: number;
  readonly kind: "issue" | "pr";
  readonly title: string;
  readonly updatedAt: string;
}

/** The owner's unread notifications on the fake, newest first. */
export const FAKE_GITHUB_NOTIFICATIONS: readonly FakeNotification[] = [
  { id: "9001", reason: "review_requested", repo: "octo-org/widgets", number: 14, kind: "pr", title: "Fix the crash on empty input", updatedAt: "2026-12-05T08:30:00Z" },
  { id: "9002", reason: "mention", repo: "octo-org/gadgets", number: 3, kind: "issue", title: "Gadget docs are out of date", updatedAt: "2026-12-04T17:00:00Z" },
  { id: "9003", reason: "subscribed", repo: "octo-org/widgets", number: 12, kind: "issue", title: "Widgets crash on empty input", updatedAt: "2026-12-04T09:00:00Z" },
];

/** GitHub's notification threads, as `GET /notifications` lists them. */
function notifications(perPage: number): FakeGitHubAnswer["body"] {
  return FAKE_GITHUB_NOTIFICATIONS.slice(0, perPage).map((notification) => ({
    id: notification.id,
    unread: true,
    reason: notification.reason,
    updated_at: notification.updatedAt,
    subject: {
      title: notification.title,
      type: notification.kind === "pr" ? "PullRequest" : "Issue",
      url: `${API}/repos/${notification.repo}/${notification.kind === "pr" ? "pulls" : "issues"}/${notification.number}`,
    },
    repository: { full_name: notification.repo, html_url: `https://github.com/${notification.repo}`, private: true },
  }));
}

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
  /** The repos it reaches that are public, where anyone reads Issues and Pull requests. */
  readonly publicRepos: ReadonlySet<string>;
  /** Its repos have no commits yet. */
  readonly emptyRepos: boolean;
}

type FakePermission = "metadata" | "issues" | "pulls" | "contents" | "actions" | "checks" | "statuses" | "issues-write";

const ASKED: readonly FakePermission[] = ["metadata", "issues", "pulls", "contents", "actions", "checks", "statuses"];

function tokenOf(authorization: string | null): FakeToken | undefined {
  const token = /^(?:Bearer|token) (\S+)$/i.exec(authorization ?? "")?.[1];
  if (token === undefined || token.includes("refused")) return undefined;
  if (token.startsWith("github_pat_")) {
    const granted = new Set<FakePermission>(ASKED.filter((permission) => !token.includes(`no${permission}`)));
    if (!token.includes("readonly")) granted.add("issues-write");
    const publicRepos = new Set<string>(token.includes("allpublic") ? FAKE_GITHUB_REPOS : token.includes("publicfirst") ? [FAKE_GITHUB_REPOS[0]] : []);
    return { kind: "fine-grained", can: (permission) => granted.has(permission), publicRepos, emptyRepos: token.includes("emptyrepos") };
  }
  if (token.startsWith("ghp_")) {
    const scopes = token.includes("notifications") ? ["notifications"] : ["repo"];
    return { kind: "classic", scopes, can: (permission) => scopes.includes("repo") || permission === "metadata", publicRepos: new Set(), emptyRepos: false };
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

const issueOf = (repo: string, number: number) => FAKE_GITHUB_ISSUES.find((issue) => issue.repo === repo && issue.number === number);
const htmlOf = (issue: FakeIssue) => `https://github.com/${issue.repo}/${issue.kind === "pr" ? "pull" : "issues"}/${issue.number}`;

/** One page of a list, as GitHub pages it (`per_page` up to 100, `page` from 1). */
function page<T>(items: readonly T[], query: URLSearchParams): T[] {
  const perPage = Math.min(Number(query.get("per_page") ?? 30) || 30, 100);
  const at = Math.max(Number(query.get("page") ?? 1) || 1, 1);
  return items.slice((at - 1) * perPage, at * perPage);
}

/** The repo's default branch: its first. */
const defaultBranch = (repo: string) => Object.keys(FAKE_GITHUB_BRANCHES[repo] ?? {})[0];

/** A ref (a branch or a full SHA) as one of the repo's commits; the default branch's when none is named. */
function commitOf(repo: string, ref: string | null): string | undefined {
  const branches = FAKE_GITHUB_BRANCHES[repo] ?? {};
  if (ref === null || ref === "") return Object.values(branches)[0];
  if (branches[ref] !== undefined) return branches[ref];
  return Object.values(branches).includes(ref) ? ref : undefined;
}

/** The repo's files at a branch: the default branch's, with what that branch changes. */
function filesAt(repo: string, ref: string): Readonly<Record<string, FakeFile>> | undefined {
  const main = defaultBranch(repo);
  if (main === undefined || FAKE_GITHUB_BRANCHES[repo]![ref] === undefined) return undefined;
  const byRef = FAKE_GITHUB_FILES[repo] ?? {};
  return { ...byRef[main], ...byRef[ref] };
}

const sizeOf = (file: FakeFile) => (typeof file === "string" ? Buffer.byteLength(file) : file instanceof Uint8Array ? file.length : file.tooLarge);

function runJson(repo: string, run: FakeRun, kind: "check" | "workflow") {
  const link = kind === "check" ? `https://github.com/${repo}/runs/${run.id}` : `https://github.com/${repo}/actions/runs/${run.id}`;
  return { id: run.id, name: run.name, status: run.status, conclusion: run.conclusion, html_url: link };
}

/** GitHub's Contents API over the fake's files: a file (base64, or no content past 1 MB), or a folder's listing. */
function contents(repo: string, path: string, ref: string | null): FakeGitHubAnswer {
  const at = ref ?? defaultBranch(repo) ?? "";
  const files = filesAt(repo, at);
  if (files === undefined) return answer(404, { message: `No commit found for the ref ${at}` });
  const file = files[path];
  if (file !== undefined) {
    const base = { type: "file", name: path.split("/").at(-1), path, sha: sha("9"), size: sizeOf(file), html_url: `https://github.com/${repo}/blob/${at}/${path}` };
    if (!(typeof file === "string" || file instanceof Uint8Array)) return answer(200, { ...base, encoding: "none", content: "" });
    // GitHub wraps its base64 at 60 characters.
    const content = Buffer.from(typeof file === "string" ? Buffer.from(file, "utf8") : file).toString("base64").replace(/.{60}/g, "$&\n");
    return answer(200, { ...base, encoding: "base64", content });
  }
  const prefix = path === "" ? "" : `${path}/`;
  const entries = new Map<string, "file" | "dir">();
  for (const name of Object.keys(files)) {
    if (!name.startsWith(prefix)) continue;
    const [first, ...deeper] = name.slice(prefix.length).split("/");
    entries.set(first!, deeper.length > 0 ? "dir" : "file");
  }
  if (entries.size === 0) return notFound();
  return answer(
    200,
    [...entries]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([name, type]) => {
        const full = `${prefix}${name}`;
        return { type, name, path: full, size: type === "dir" ? 0 : sizeOf(files[full]!), html_url: `https://github.com/${repo}/${type === "dir" ? "tree" : "blob"}/${at}/${full}` };
      }),
  );
}

/** The reads of a repo beyond search: an issue or PR and its thread, the latest commit on a ref, its CI, and files. */
function repoRead(repo: string, rest: string, query: URLSearchParams, can: (permission: FakePermission) => boolean): FakeGitHubAnswer | undefined {
  let match: RegExpExecArray | null;
  if ((match = /^\/pulls\/(\d+)\/files$/.exec(rest)) !== null) {
    const issue = issueOf(repo, Number(match[1]));
    const thread = FAKE_GITHUB_THREADS[`${repo}#${match[1]}`];
    if (issue?.kind !== "pr" || thread === undefined) return notFound();
    if (!can("pulls")) return notAccessible();
    return answer(200, page(thread.files ?? [], query).map((filename) => ({ filename, status: "modified" })));
  }
  if ((match = /^\/commits\/([0-9a-f]{40})\/status$/.exec(rest)) !== null) {
    if (!can("statuses")) return notAccessible();
    const statuses = FAKE_GITHUB_CI[match[1]!]?.statuses ?? [];
    const states = statuses.map((status) => status.state);
    const state = states.some((one) => one === "failure" || one === "error") ? "failure" : states.includes("pending") || states.length === 0 ? "pending" : "success";
    return answer(200, {
      state,
      sha: match[1],
      total_count: statuses.length,
      statuses: statuses.map((status) => ({ context: status.context, state: status.state, target_url: status.targetUrl, description: null })),
    });
  }
  if ((match = /^\/(issues|pulls)\/(\d+)(\/comments|\/reviews)?$/.exec(rest)) !== null) {
    const [, collection, number, sub] = match;
    const issue = issueOf(repo, Number(number));
    const thread = FAKE_GITHUB_THREADS[`${repo}#${number}`];
    if (issue === undefined || thread === undefined || (collection === "pulls" && issue.kind !== "pr")) return notFound();
    if (!can(issue.kind === "pr" ? "pulls" : "issues")) return notAccessible();
    if (collection === "issues" && sub === "/comments") {
      return answer(200, page(thread.comments, query).map((comment) => ({ user: { login: comment.author }, created_at: comment.createdAt, body: comment.body })));
    }
    if (collection === "pulls" && sub === "/reviews") {
      return answer(200, page(thread.reviews ?? [], query).map((review) => ({ user: { login: review.author }, state: review.state, submitted_at: review.createdAt, body: review.body })));
    }
    if (sub !== undefined) return notFound();
    const common = {
      number: issue.number,
      title: issue.title,
      state: issue.state,
      user: { login: issue.author },
      html_url: htmlOf(issue),
      body: thread.body,
      created_at: thread.createdAt,
      updated_at: issue.updatedAt,
      comments: issue.comments,
      labels: issue.labels.map((name) => ({ name })),
    };
    if (collection === "issues") return answer(200, { ...common, ...(issue.kind === "pr" && { pull_request: { html_url: htmlOf(issue) } }) });
    const head = FAKE_GITHUB_BRANCHES[repo]?.[thread.head ?? ""];
    return answer(200, {
      ...common,
      draft: issue.draft ?? false,
      merged: thread.merged ?? false,
      head: { ref: thread.head, sha: head },
      base: { ref: thread.base },
      changed_files: thread.files?.length ?? 0,
    });
  }
  if (rest === "/commits") {
    const commit = commitOf(repo, query.get("sha"));
    if (commit === undefined) return answer(404, { message: `No commit found for SHA: ${query.get("sha")}` });
    return answer(200, [{ sha: commit, html_url: `https://github.com/${repo}/commit/${commit}` }]);
  }
  if ((match = /^\/commits\/([0-9a-f]{40})\/check-runs$/.exec(rest)) !== null) {
    if (!can("checks")) return notAccessible();
    const runs = (FAKE_GITHUB_CI[match[1]!]?.checkRuns ?? []).map((run) => runJson(repo, run, "check"));
    return answer(200, { total_count: runs.length, check_runs: page(runs, query) });
  }
  if (rest === "/actions/runs") {
    if (!can("actions")) return notAccessible();
    const commits = Object.values(FAKE_GITHUB_BRANCHES[repo] ?? {}).filter((commit) => query.get("head_sha") === null || commit === query.get("head_sha"));
    const runs = commits.flatMap((commit) => FAKE_GITHUB_CI[commit]?.workflowRuns ?? []).map((run) => runJson(repo, run, "workflow"));
    return answer(200, { total_count: runs.length, workflow_runs: page(runs, query) });
  }
  if ((match = /^\/contents(?:\/(.*))?$/.exec(rest)) !== null) {
    if (!can("contents")) return notAccessible();
    const path = (match[1] ?? "").split("/").filter((segment) => segment !== "").map(decodeURIComponent).join("/");
    return contents(repo, path, query.get("ref"));
  }
  return undefined;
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
    // GitHub's notifications API takes classic tokens only (with `notifications` or `repo`).
    if (method === "GET" && path === "/notifications") {
      return token.kind === "classic" ? answer(200, notifications(Number(request.query.get("per_page") ?? 50) || 50), scopes) : notAccessible();
    }
    if (token.kind === "classic" && !token.scopes!.includes("repo")) return notFound();
    if (method === "GET" && path === "/user/repos") {
      return answer(200, FAKE_GITHUB_REPOS.map((full_name) => ({ full_name, private: !token.publicRepos.has(full_name) })), scopes);
    }
    if (method === "GET" && path === "/search/issues") return search(request.query.get("q") ?? "", Number(request.query.get("per_page") ?? 30) || 30);
    const repo = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
    if (repo === null || !(FAKE_GITHUB_REPOS as readonly string[]).includes(repo[1]!)) return notFound();
    const rest = repo[2] ?? "";
    const isPublic = token.publicRepos.has(repo[1]!);
    const allowed = (permission: FakePermission, body: unknown) => (token.can(permission) ? answer(200, body, scopes) : notAccessible());
    // On a public repo anyone reads issues and pull requests, with or without the permission.
    const listed = (permission: FakePermission) => (isPublic ? answer(200, [], scopes) : allowed(permission, []));
    if (method === "GET" && rest === "") return allowed("metadata", { full_name: repo[1], private: !isPublic, default_branch: "main" });
    if (method === "GET" && rest === "/issues") return listed("issues");
    if (method === "GET" && rest === "/pulls") return listed("pulls");
    // A repo with no commits: no contents and no commits to have a status.
    if (method === "GET" && token.emptyRepos && token.can("contents") && rest.startsWith("/contents")) return answer(404, { message: "This repository is empty." });
    if (method === "GET" && token.emptyRepos && /^\/commits\/[^/]+\/status$/.test(rest)) {
      return token.can("statuses") ? answer(409, { message: "Git Repository is empty." }) : notAccessible();
    }
    // The card's probe of commit statuses, at the default branch.
    if (method === "GET" && rest === "/commits/main/status") return allowed("statuses", { state: "pending", total_count: 0, statuses: [] });
    if (method === "GET") {
      const read = repoRead(repo[1]!, rest, request.query, token.can);
      if (read !== undefined) return read;
    }
    // An approved comment on an issue or PR, or a new issue (ADR-0015): kept, and answered with its link.
    const comment = /^\/issues\/(\d+)\/comments$/.exec(rest);
    if (method === "POST" && (comment !== null || rest === "/issues")) return this.#write(request, repo[1]!, comment === null ? undefined : Number(comment[1]), token);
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
