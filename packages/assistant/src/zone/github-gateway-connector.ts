/**
 * The real GitHub connector: GitHub's REST API, reached only through the
 * Assistant gateway, which holds the Assistant's GitHub token (ADR-0004,
 * amendment). The Assistant carries the gateway's key, never the token.
 * Read-only three ways:
 * - the gateway forwards only GETs on its GitHub allow-list;
 * - the fetch it gets refuses anything but GETs to the gateway's `/github`,
 *   so even a bug here can't write;
 * - the GitHubConnector interface has no method that writes.
 */
import { GATEWAY_GITHUB_PATH, GATEWAY_REFUSAL_HEADER, type GatewayRefusal } from "../gateway-protocol.ts";
import { NotConnectedError } from "./connectors.ts";
import { gatewayBase } from "./gateway-address.ts";
import {
  bounded,
  checkedNumber,
  checkedRepo,
  DEFAULT_GITHUB_LIMIT,
  GITHUB_PR_FILES_MAX,
  GITHUB_READ_BODY_CUT,
  GITHUB_COMMENT_MAX,
  GITHUB_COMMENTS_MAX,
  GITHUB_FILE_BYTES_MAX,
  GITHUB_FILE_TEXT_MAX,
  GITHUB_FOLDER_MAX,
  GITHUB_REVIEWS_MAX,
  namesKind,
  overall,
  searchText,
  tally,
  type GitHubCiQuery,
  type GitHubCiReport,
  type GitHubCiTally,
  type GitHubComment,
  type GitHubConnector,
  type GitHubFile,
  type GitHubFileQuery,
  type GitHubFolder,
  type GitHubFolderEntry,
  type GitHubIssueHit,
  type GitHubItem,
  type GitHubItemRef,
  type GitHubReview,
  type GitHubRunFacts,
  type GitHubSearchQuery,
  type GitHubUnreadable,
} from "./github-connector.ts";

export interface GitHubFetchInit {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

export type GitHubFetchFn = (url: string, init?: GitHubFetchInit) => Promise<Response>;

/** GitHub refused the Assistant's token: revoked, expired or deleted. Like having none, every lookup says so. */
export class GitHubRefusedError extends NotConnectedError {
  constructor() {
    super(
      "GitHub refused the Assistant's token: it was revoked, has expired or was deleted.",
      "The owner can connect GitHub for the Assistant again on the factory's Connections page (Settings → Connections).",
    );
    this.name = "GitHubRefusedError";
  }
}

/** The Assistant gateway, which holds its GitHub token, isn't answering. Nothing hands the Assistant the token instead. */
export class GitHubGatewayDownError extends NotConnectedError {
  constructor() {
    super(
      "The Assistant gateway isn't answering, so it can't reach GitHub right now.",
      "The factory starts the gateway again with the Assistant's next Task; if this keeps happening, the owner can check the factory's log.",
    );
    this.name = "GitHubGatewayDownError";
  }
}

/** A GitHub token the Assistant holds, with a gateway that isn't running: every lookup says so. */
const gatewayDown = async (): Promise<never> => {
  throw new GitHubGatewayDownError();
};
export const GITHUB_GATEWAY_DOWN: GitHubConnector = { search: gatewayDown, read: gatewayDown, file: gatewayDown, ci: gatewayDown };

class GitHubReadOnlyError extends Error {
  constructor(method: string, url: string) {
    super(`The Assistant's GitHub connector can only read; refused ${method} ${url}.`);
    this.name = "GitHubReadOnlyError";
  }
}

/** Wraps fetch so it can only GET GitHub paths on the Assistant gateway at `gatewayUrl`; anything else is refused before it leaves the process. */
export function githubReadOnlyFetch(inner: GitHubFetchFn, gatewayUrl: string): GitHubFetchFn {
  const root = `${gatewayBase(gatewayUrl)}${GATEWAY_GITHUB_PATH}/`;
  return (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" || init.body !== undefined || !url.startsWith(root)) return Promise.reject(new GitHubReadOnlyError(method, url));
    return inner(url, init);
  };
}

/** How a GitHub connector reaches the Assistant gateway: the main token's and the notifications token's alike. */
export interface GatewayGitHubOptions {
  /** The gateway's key: what the Assistant carries in place of the GitHub tokens. */
  readonly key: string;
  /** ASSISTANT_GATEWAY_URL. */
  readonly gatewayUrl: string;
  /** Should be `githubReadOnlyFetch(...)` for the same gateway. */
  readonly fetch: GitHubFetchFn;
  /** GitHub refused the token, so the Assistant can say "refused" from then on. */
  readonly onRefused?: () => void;
  /** The gateway didn't answer. */
  readonly onGatewayDown?: () => void;
}

export type Json = Record<string, unknown>;

/** What a read means by GitHub refusing its token, and by the gateway holding none. */
export interface GatewayGitHubRefusals {
  /** The gateway's refusal saying GitHub refused this read's token, and the error to throw then. */
  readonly refusedBy: GatewayRefusal;
  readonly refused: () => Error;
  /** The error to throw when the gateway holds no token for it; otherwise the gateway's own words. */
  readonly notHeld?: () => Error;
}

/**
 * One GET through the Assistant gateway's `/github`: GitHub's JSON body
 * (undefined when it sent none), or an error saying why not: the gateway is
 * down, GitHub refused the token (after `onRefused`), the gateway refused the
 * read, or GitHub answered with an error.
 */
export async function gatewayGitHubGet(options: GatewayGitHubOptions, path: string, refusals: GatewayGitHubRefusals): Promise<unknown> {
  let response: Response;
  try {
    response = await options.fetch(`${gatewayBase(options.gatewayUrl)}${GATEWAY_GITHUB_PATH}${path}`, { headers: { authorization: `Bearer ${options.key}` } });
  } catch (error) {
    if (error instanceof GitHubReadOnlyError) throw error;
    options.onGatewayDown?.();
    throw new GitHubGatewayDownError();
  }
  const refusal = response.headers.get(GATEWAY_REFUSAL_HEADER);
  const body = (await response.json().catch(() => undefined)) as unknown;
  const said = (body ?? {}) as Json;
  if (refusal === refusals.refusedBy) {
    options.onRefused?.();
    throw refusals.refused();
  }
  if (refusal === "not-held" && refusals.notHeld !== undefined) throw refusals.notHeld();
  if (refusal !== null) {
    const message = (said.error as { message?: unknown } | undefined)?.message;
    throw new Error(typeof message === "string" ? message : `The Assistant gateway refused that (${refusal}).`);
  }
  if (!response.ok) {
    const message = typeof said.message === "string" ? `: ${said.message}` : ".";
    throw new Error(`GitHub answered ${response.status} to ${path.split("?")[0]}${message}`);
  }
  return body;
}

const MAIN_TOKEN: GatewayGitHubRefusals = { refusedBy: "github-refused", refused: () => new GitHubRefusedError() };

export class GatewayGitHub implements GitHubConnector {
  readonly #options: GatewayGitHubOptions;

  constructor(options: GatewayGitHubOptions) {
    this.#options = options;
  }

  async #json(path: string): Promise<Json> {
    return ((await gatewayGitHubGet(this.#options, path, MAIN_TOKEN)) ?? {}) as Json;
  }

  async #list(path: string): Promise<Json[]> {
    const body: unknown = await this.#json(path);
    return Array.isArray(body) ? (body as Json[]) : [];
  }

  /** What GitHub let the token read, or, for anything but "not connected", why not: so one unreadable part doesn't sink the rest. */
  async #readable<T>(read: () => Promise<T>): Promise<T | GitHubUnreadable> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof NotConnectedError || error instanceof GitHubReadOnlyError) throw error;
      return { unreadable: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The latest GITHUB_COMMENTS_MAX of an issue's comments (GitHub lists them oldest first): its last page, and the one before when that is short. */
  async #latestComments(base: string, number: number, count: number): Promise<GitHubComment[]> {
    if (count <= 0) return [];
    const perPage = GITHUB_COMMENTS_MAX;
    const last = Math.max(1, Math.ceil(count / perPage));
    const pages = last > 1 && count % perPage !== 0 ? [last - 1, last] : [last];
    const lists = await Promise.all(pages.map((page) => this.#list(`${base}/issues/${number}/comments?per_page=${perPage}&page=${page}`)));
    return lists
      .flat()
      .slice(-perPage)
      .map((comment) => {
        const { text, truncated } = bounded(String(comment.body ?? ""), GITHUB_COMMENT_MAX);
        return { author: loginOf(comment.user), createdAt: String(comment.created_at ?? ""), body: text, ...(truncated && { truncated: true as const }) };
      });
  }

  /** A commit's check runs, tallied. */
  async #checkRuns(base: string, sha: string): Promise<GitHubCiTally> {
    const { check_runs: runs } = await this.#json(`${base}/commits/${sha}/check-runs?per_page=100`);
    return tally((Array.isArray(runs) ? (runs as Json[]) : []).map(runFacts));
  }

  async read(ref: GitHubItemRef): Promise<GitHubItem> {
    const repo = checkedRepo(ref.repo);
    const number = checkedNumber(ref.number);
    const base = `/repos/${repo}`;
    const issue = await this.#json(`${base}/issues/${number}`);
    const pr = issue.pull_request !== undefined && issue.pull_request !== null;
    const commentCount = Number(issue.comments ?? 0);
    const [comments, pull, reviews, files] = await Promise.all([
      this.#latestComments(base, number, commentCount),
      pr ? this.#json(`${base}/pulls/${number}`) : undefined,
      pr ? this.#list(`${base}/pulls/${number}/reviews?per_page=100`) : undefined,
      pr ? this.#readable(async () => (await this.#list(`${base}/pulls/${number}/files?per_page=${GITHUB_PR_FILES_MAX}`)).slice(0, GITHUB_PR_FILES_MAX).map((file) => String(file.filename ?? ""))) : undefined,
    ]);
    const body = bounded(String(issue.body ?? ""), GITHUB_READ_BODY_CUT);
    const item: GitHubItem = {
      repo,
      number,
      kind: pr ? "pr" : "issue",
      title: String(issue.title ?? ""),
      state: issue.state === "closed" ? "closed" : "open",
      author: loginOf(issue.user),
      createdAt: String(issue.created_at ?? ""),
      updatedAt: String(issue.updated_at ?? ""),
      link: String(issue.html_url ?? ""),
      labels: labelsOf(issue.labels),
      body: body.text,
      ...(body.truncated && { bodyTruncated: true as const }),
      commentCount,
      comments,
    };
    if (pull === undefined) return item;
    const head = (pull.head ?? {}) as Json;
    const sha = String(head.sha ?? "");
    return {
      ...item,
      draft: pull.draft === true,
      merged: pull.merged === true,
      head: String(head.ref ?? ""),
      base: String(((pull.base ?? {}) as Json).ref ?? ""),
      reviews: (reviews ?? []).slice(-GITHUB_REVIEWS_MAX).map(reviewOf),
      checks: /^[0-9a-f]{40}$/.test(sha) ? await this.#readable(() => this.#checkRuns(base, sha)) : { unreadable: "GitHub gave no head commit for this pull request." },
      ...(typeof pull.changed_files === "number" && { changedFiles: pull.changed_files }),
      ...(files !== undefined && { files }),
    };
  }

  /** A commit's workflow runs, tallied. */
  async #workflowRuns(base: string, sha: string): Promise<GitHubCiTally> {
    const { workflow_runs: runs } = await this.#json(`${base}/actions/runs?${new URLSearchParams({ head_sha: sha, per_page: "100" })}`);
    return tally((Array.isArray(runs) ? (runs as Json[]) : []).map(runFacts));
  }

  /** A commit's combined status, tallied: each service's latest status, `pending` still running. */
  async #statuses(base: string, sha: string): Promise<GitHubCiTally> {
    const { statuses } = await this.#json(`${base}/commits/${sha}/status?per_page=100`);
    return tally((Array.isArray(statuses) ? (statuses as Json[]) : []).map(statusFacts));
  }

  async ci(query: GitHubCiQuery): Promise<GitHubCiReport> {
    const repo = checkedRepo(query.repo);
    const base = `/repos/${repo}`;
    const ref = query.ref?.trim() || undefined;
    if (query.pr !== undefined && ref !== undefined) throw new Error("Give a pull request or a ref, not both.");
    let target: string;
    let sha: string;
    if (query.pr !== undefined) {
      const number = checkedNumber(query.pr);
      target = `PR #${number}`;
      sha = String(((await this.#json(`${base}/pulls/${number}`)).head as Json | undefined)?.sha ?? "");
    } else {
      // The latest commit on the ref (in the query, so a branch name with slashes is fine), or on the default branch.
      target = ref ?? "the default branch";
      const [latest] = await this.#list(`${base}/commits?${new URLSearchParams({ ...(ref !== undefined && { sha: ref }), per_page: "1" })}`);
      sha = String(latest?.sha ?? "");
    }
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`GitHub gave no commit for ${target} on ${repo}.`);
    // Each part on its own: a token that can't read one (check runs want a Checks permission fine-grained tokens may not get) still reports the rest.
    const [checkRuns, workflowRuns, statuses] = await Promise.all([
      this.#readable(() => this.#checkRuns(base, sha)),
      this.#readable(() => this.#workflowRuns(base, sha)),
      this.#readable(() => this.#statuses(base, sha)),
    ]);
    return { repo, target, sha, result: overall(checkRuns, workflowRuns, statuses), checkRuns, workflowRuns, statuses };
  }

  async file(query: GitHubFileQuery): Promise<GitHubFile | GitHubFolder> {
    const repo = checkedRepo(query.repo);
    const path = checkedPath(query.path ?? "");
    const ref = query.ref?.trim() || undefined;
    const encoded = path === "" ? "" : `/${path.split("/").map(encodeURIComponent).join("/")}`;
    const found: unknown = await this.#json(`/repos/${repo}/contents${encoded}${ref === undefined ? "" : `?${new URLSearchParams({ ref })}`}`);
    const at = { repo, path, ...(ref !== undefined && { ref }) };
    if (Array.isArray(found)) {
      const entries = (found as Json[]).map(entryOf);
      return { kind: "folder", ...at, entries: entries.slice(0, GITHUB_FOLDER_MAX), truncated: entries.length > GITHUB_FOLDER_MAX };
    }
    const file = found as Json;
    const where = `${repo}:${path}`;
    if (file.type !== "file") throw new Error(`${where} is a ${String(file.type ?? "thing")}, not a file or folder I can read.`);
    const size = Number(file.size ?? 0);
    if (size > GITHUB_FILE_BYTES_MAX || file.encoding !== "base64") {
      throw new Error(`${where} is too large to read (${size} bytes; I read files up to ${GITHUB_FILE_BYTES_MAX} bytes).`);
    }
    const bytes = Buffer.from(String(file.content ?? ""), "base64");
    const text = textOf(bytes);
    if (text === undefined) throw new Error(`${where} is a binary file, so I can't read it as text.`);
    const cut = bounded(text, GITHUB_FILE_TEXT_MAX);
    return { kind: "file", ...at, size, text: cut.text, truncated: cut.truncated, link: String(file.html_url ?? "") };
  }

  async search(query: GitHubSearchQuery): Promise<readonly GitHubIssueHit[]> {
    const limit = query.limit ?? DEFAULT_GITHUB_LIMIT;
    // GitHub's issue search wants issues or pull requests named in each query: both, when the owner didn't say.
    const kinds: (("issue" | "pr") | undefined)[] = query.kind !== undefined ? [query.kind] : namesKind(query.text) ? [undefined] : ["issue", "pr"];
    const pages = await Promise.all(
      kinds.map((kind) => {
        const params = new URLSearchParams({ q: searchText(query, kind), sort: "updated", order: "desc", per_page: String(limit) });
        return this.#json(`/search/issues?${params}`);
      }),
    );
    return pages
      .flatMap(({ items }) => (Array.isArray(items) ? (items as Json[]) : []))
      .map(hitOf)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }
}

const loginOf = (user: unknown) => String((user as { login?: unknown } | null | undefined)?.login ?? "");
const labelsOf = (labels: unknown) =>
  Array.isArray(labels) ? (labels as { name?: unknown }[]).flatMap((label) => (typeof label?.name === "string" ? [label.name] : [])) : [];

const REVIEW_STATES = new Set<GitHubReview["state"]>(["approved", "changes_requested", "commented", "dismissed", "pending"]);

function reviewOf(review: Json): GitHubReview {
  const state = String(review.state ?? "").toLowerCase() as GitHubReview["state"];
  const { text, truncated } = bounded(String(review.body ?? ""), GITHUB_COMMENT_MAX);
  return {
    author: loginOf(review.user),
    state: REVIEW_STATES.has(state) ? state : "commented",
    submittedAt: String(review.submitted_at ?? ""),
    body: text,
    ...(truncated && { truncated: true as const }),
  };
}

const ENTRY_TYPES = new Set<GitHubFolderEntry["type"]>(["file", "dir", "symlink", "submodule"]);

function entryOf(entry: Json): GitHubFolderEntry {
  const type = String(entry.type ?? "") as GitHubFolderEntry["type"];
  const known = ENTRY_TYPES.has(type) ? type : "file";
  return { name: String(entry.name ?? ""), path: String(entry.path ?? ""), type: known, ...(known === "file" && { size: Number(entry.size ?? 0) }) };
}

/** Bytes as UTF-8 text, or undefined for a binary file: one with a NUL byte or that isn't valid UTF-8. */
function textOf(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** A path in a repo, without leading or trailing slashes; one that climbs out, or names a dot segment, is refused. */
function checkedPath(path: string): string {
  const segments = path.trim().split("/").filter((segment) => segment !== "");
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("\\"))) throw new Error(`"${path}" isn't a path in the repo.`);
  return segments.join("/");
}

/** A check run or workflow run, as tally() counts it. */
function runFacts(run: Json): GitHubRunFacts {
  return { name: String(run.name ?? ""), status: String(run.status ?? ""), conclusion: typeof run.conclusion === "string" ? run.conclusion : null, link: String(run.html_url ?? "") };
}

/** A commit status, as tally() counts it: `pending` still runs; otherwise its state is its conclusion. */
function statusFacts(status: Json): GitHubRunFacts {
  const state = String(status.state ?? "");
  return { name: String(status.context ?? ""), status: state === "pending" ? "in_progress" : "completed", conclusion: state === "pending" ? null : state, link: String(status.target_url ?? "") };
}

/** One search result as the Assistant sees it: its facts, never its body. */
function hitOf(item: Json): GitHubIssueHit {
  const repo = String(item.repository_url ?? "").replace(/^.*\/repos\//, "");
  const labels = labelsOf(item.labels);
  const pr = item.pull_request !== undefined && item.pull_request !== null;
  return {
    repo,
    number: Number(item.number),
    kind: pr ? "pr" : "issue",
    title: String(item.title ?? ""),
    state: item.state === "closed" ? "closed" : "open",
    author: loginOf(item.user),
    updatedAt: String(item.updated_at ?? ""),
    link: String(item.html_url ?? ""),
    labels,
    comments: Number(item.comments ?? 0),
    ...(pr && item.draft === true && { draft: true }),
  };
}
