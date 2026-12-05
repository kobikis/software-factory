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
import { GATEWAY_GITHUB_PATH, GATEWAY_REFUSAL_HEADER } from "../gateway-protocol.ts";
import { NotConnectedError } from "./connectors.ts";
import { gatewayBase } from "./gateway-address.ts";
import { DEFAULT_GITHUB_LIMIT, namesKind, searchText, type GitHubConnector, type GitHubIssueHit, type GitHubSearchQuery } from "./github-connector.ts";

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
export const GITHUB_GATEWAY_DOWN: GitHubConnector = {
  search: async () => {
    throw new GitHubGatewayDownError();
  },
};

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

export interface GatewayGitHubOptions {
  /** The gateway's key: what the Assistant carries in place of the GitHub token. */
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

type Json = Record<string, unknown>;

export class GatewayGitHub implements GitHubConnector {
  readonly #options: GatewayGitHubOptions;
  readonly #root: string;

  constructor(options: GatewayGitHubOptions) {
    this.#options = options;
    this.#root = `${gatewayBase(options.gatewayUrl)}${GATEWAY_GITHUB_PATH}`;
  }

  async #json(path: string): Promise<Json> {
    let response: Response;
    try {
      response = await this.#options.fetch(`${this.#root}${path}`, { headers: { authorization: `Bearer ${this.#options.key}` } });
    } catch (error) {
      if (error instanceof GitHubReadOnlyError) throw error;
      this.#options.onGatewayDown?.();
      throw new GitHubGatewayDownError();
    }
    const refusal = response.headers.get(GATEWAY_REFUSAL_HEADER);
    const body = (await response.json().catch(() => ({}))) as Json;
    if (refusal === "github-refused") {
      this.#options.onRefused?.();
      throw new GitHubRefusedError();
    }
    if (refusal !== null) {
      const message = (body.error as { message?: unknown } | undefined)?.message;
      throw new Error(typeof message === "string" ? message : `The Assistant gateway refused that (${refusal}).`);
    }
    if (!response.ok) {
      const message = typeof body.message === "string" ? `: ${body.message}` : ".";
      throw new Error(`GitHub answered ${response.status} to ${path.split("?")[0]}${message}`);
    }
    return body;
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

/** One search result as the Assistant sees it: its facts, never its body. */
function hitOf(item: Json): GitHubIssueHit {
  const repo = String(item.repository_url ?? "").replace(/^.*\/repos\//, "");
  const labels = Array.isArray(item.labels) ? (item.labels as { name?: unknown }[]).flatMap((label) => (typeof label?.name === "string" ? [label.name] : [])) : [];
  const pr = item.pull_request !== undefined && item.pull_request !== null;
  return {
    repo,
    number: Number(item.number),
    kind: pr ? "pr" : "issue",
    title: String(item.title ?? ""),
    state: item.state === "closed" ? "closed" : "open",
    author: String((item.user as { login?: unknown } | undefined)?.login ?? ""),
    updatedAt: String(item.updated_at ?? ""),
    link: String(item.html_url ?? ""),
    labels,
    comments: Number(item.comments ?? 0),
    ...(pr && item.draft === true && { draft: true }),
  };
}
