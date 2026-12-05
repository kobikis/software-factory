/**
 * What the factory, the Assistant gateway and the Assistant agree on
 * (ADR-0004, amendment). The gateway is a process of its own that holds the
 * Assistant's Google refresh token and Claude token; the Assistant gets only
 * the gateway's loopback address and a key for it, which stands in for both
 * tokens.
 *
 * - The factory hands the gateway its tokens as one JSON line on stdin
 *   (`GatewayConfig`), never in its env or on its command line, and hears
 *   back over IPC where it listens (`FromGateway`).
 * - The Assistant sends every Google read to `<url>/google/…`, every GitHub
 *   read to `<url>/github/…`, every
 *   Claude request to `<url>/anthropic/…` (as ANTHROPIC_BASE_URL), and on a
 *   local model every Ollama request to `<url>/ollama/…`, carrying
 *   the key as `authorization: Bearer <key>` or `x-api-key: <key>`. The
 *   gateway swaps it for the real credential, or refuses.
 * - A refusal from the gateway itself carries the `x-sf-gateway` header with
 *   one of `GatewayRefusal`, so the Assistant can tell it from Google's or
 *   Claude's own answer.
 *
 * This file imports nothing, so all three can share it without reaching into each other.
 */

/** Where the gateway forwards Google reads: Gmail, Calendar and Drive under the same paths as Google's own. */
export const GATEWAY_GOOGLE_PATH = "/google";
/** Where the gateway forwards the Anthropic API: the Assistant's ANTHROPIC_BASE_URL. */
export const GATEWAY_ANTHROPIC_PATH = "/anthropic";
/** Where the gateway forwards GitHub reads: GitHub's REST API paths on its allow-list, under the same paths as GitHub's own. */
export const GATEWAY_GITHUB_PATH = "/github";
/** Where the gateway forwards the local model's requests: Ollama on this machine's loopback. */
export const GATEWAY_OLLAMA_PATH = "/ollama";
/** The header on every answer the gateway makes itself, naming why. */
export const GATEWAY_REFUSAL_HEADER = "x-sf-gateway";

/**
 * Why the gateway answered itself rather than forwarding:
 * - `unauthorized`: the caller didn't carry the gateway's key;
 * - `refused-write`: anything but a GET to Google or GitHub;
 * - `refused-api`: a Google API other than reading Gmail, Calendar and Drive, a GitHub path off its allow-list, or an Anthropic path other than its API;
 * - `refused-path`: anywhere else (another host, an odd path);
 * - `refused-model`: a local-model request naming no model, or one of Ollama's cloud models (which run on ollama.com);
 * - `not-held`: the gateway holds no credential for that (no Google grant, no GitHub token, no Claude token);
 * - `google-refused`: Google refused the refresh token (the grant was revoked or has expired);
 * - `google-scope`: Google says the token can do more than read, so the gateway won't use it;
 * - `github-refused`: GitHub refused the Assistant's token (revoked, expired or deleted);
 * - `github-notifications-refused`: GitHub refused the Assistant's notifications token (revoked, expired or deleted);
 * - `github-scope`: GitHub says the notifications token isn't a classic token with only the `notifications` scope, so the gateway won't use it;
 * - `upstream-failed`: Google, GitHub, Anthropic or the local model couldn't be reached.
 */
export type GatewayRefusal =
  | "unauthorized"
  | "refused-write"
  | "refused-api"
  | "refused-path"
  | "refused-model"
  | "not-held"
  | "google-refused"
  | "google-scope"
  | "github-refused"
  | "github-notifications-refused"
  | "github-scope"
  | "upstream-failed";

/** Which kind of Claude credential the gateway holds, so the Assistant knows which placeholder to hand Claude Code. */
export type GatewayClaudeKind = "api-key" | "oauth-token";

/** What the factory hands the gateway on stdin: secrets, all but the bases. */
export interface GatewayConfig {
  /** The key the Assistant carries instead of the tokens. Fresh for each gateway. */
  readonly key: string;
  /** The Assistant's own read-only Google access. */
  readonly google?: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly refreshToken: string;
    /** The test-only fake Google on loopback (plain http), instead of Google. */
    readonly apiBase?: string;
  };
  /** The Assistant's own GitHub token (a fine-grained personal access token), for the reads on the gateway's allow-list. */
  readonly github?: {
    readonly token: string;
    /** Its notifications token (a classic token with only the `notifications` scope), for `GET /notifications` alone. */
    readonly notificationsToken?: string;
    /** The test-only fake GitHub on loopback (plain http), instead of api.github.com. */
    readonly apiBase?: string;
  };
  /** The Assistant's own Claude credential. */
  readonly claude?: { readonly kind: GatewayClaudeKind; readonly value: string };
  /** A test-only Anthropic API on loopback (plain http), instead of api.anthropic.com. */
  readonly anthropicApiBase?: string;
  /** Ollama's address, on this machine's loopback (plain http), when the Assistant runs on a local model. Not a secret. */
  readonly ollamaBase?: string;
}

/**
 * An approved GitHub write (ADR-0015): a comment on an issue or pull request,
 * or a new issue. The Assistant proposes one; only the factory, on the
 * owner's approval, hands it to the gateway, which makes it once. `body` and
 * `title` are posted exactly as they are.
 */
export type GitHubWrite =
  | { readonly op: "comment"; readonly repo: string; readonly number: number; readonly body: string }
  | { readonly op: "open-issue"; readonly repo: string; readonly title: string; readonly body: string };

/** The longest issue title, as GitHub takes it. */
export const GITHUB_TITLE_LIMIT = 256;
/** The longest comment or issue text: short enough to show in full in one Slack or Telegram message beside its fields. */
export const GITHUB_BODY_LIMIT = 3000;

/** `owner/name` as GitHub spells them: no dot-only name, no path. */
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.+$)[A-Za-z0-9_.-]{1,100}$/;
/** Control characters, which a title never holds. */
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Control characters other than a line break or a tab, which a text never holds. */
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * A GitHub write, checked field by field (repo `owner/name`, a positive whole
 * number, a title on one line, the length limits), or nothing. Nothing is
 * trimmed or cut: what passes is what would be posted.
 */
export function checkGitHubWrite(value: unknown): GitHubWrite | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { op, repo, number, title, body } = value as Record<string, unknown>;
  if (typeof repo !== "string" || !GITHUB_REPO.test(repo)) return undefined;
  if (typeof body !== "string" || body.length > GITHUB_BODY_LIMIT || CONTROL_IN_TEXT.test(body)) return undefined;
  if (op === "comment") {
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 || body.trim() === "") return undefined;
    return { op, repo, number, body };
  }
  if (op === "open-issue") {
    if (typeof title !== "string" || title.trim() === "" || title.length > GITHUB_TITLE_LIMIT || CONTROL.test(title)) return undefined;
    return { op, repo, title, body };
  }
  return undefined;
}

/**
 * Why the gateway didn't make an approved GitHub write:
 * - `invalid`: it isn't a write the gateway makes (see `checkGitHubWrite`);
 * - `repeat`: a write with that id was already made (or tried) once;
 * - `altered`: a write with that id, but different content, was already made (or tried);
 * - `not-held`: the gateway holds no GitHub token;
 * - `no-permission`: GitHub says the token can't write there;
 * - `not-found`: GitHub found no such repo, issue or pull request (or the token can't see it);
 * - `github-refused`: GitHub refused the token or the write;
 * - `upstream-failed`: GitHub couldn't be reached.
 */
export type GitHubWriteRefusal = "invalid" | "repeat" | "altered" | "not-held" | "no-permission" | "not-found" | "github-refused" | "upstream-failed";

/** What came of an approved GitHub write: the comment's or issue's link, or why not, in words for the owner. */
export type GitHubWriteResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly refusal: GitHubWriteRefusal; readonly reason: string };

/**
 * From the factory to the gateway, over IPC: the factory–gateway channel.
 * The Assistant has no way onto it; its only way to the gateway is HTTP,
 * which refuses every GitHub write. `requestId` pairs the answer with its
 * request; `writeId` is what the gateway makes once.
 */
export type ToGateway = { readonly type: "GitHubWrite"; readonly requestId: string; readonly writeId: string; readonly write: GitHubWrite };

/** From the gateway to the factory, over IPC. Never a credential. */
export type FromGateway =
  | { readonly type: "GatewayReady"; readonly port: number }
  | { readonly type: "GatewayFailed"; readonly reason: string }
  | { readonly type: "GitHubWriteDone"; readonly requestId: string; readonly result: GitHubWriteResult };
