/**
 * A Telegram bot token's shape anywhere in a text, for scans that keep tokens
 * out of what Surfaces show and out of committed code (the Diff check).
 */
export const TELEGRAM_TOKEN_PATTERN = /\b\d{5,20}:[A-Za-z0-9_-]{30,80}/;

/**
 * Shapes of the secrets connections use (Slack bot and app tokens, Telegram
 * bot tokens, Anthropic keys and tokens, Google refresh and access tokens,
 * Google client secrets, GitHub tokens). Connection state is for Surfaces to show, so
 * anything shaped like one is refused there, wherever it appears. A prefix
 * is enough to refuse a detail; it is too little to call code a credential.
 */
export const SECRET_SHAPES: readonly RegExp[] = [/xox[a-z]-/i, /xapp-/i, /sk-ant-/i, /\b1\/\/[\w-]{6,}/, /\bya29\./, /GOCSPX-/, TELEGRAM_TOKEN_PATTERN, /github_pat_/i, /\bgh[pousr]_[A-Za-z0-9]/];

/** A kind of credential, and its shape anywhere in a line. */
export interface CredentialShape {
  /** What it is, e.g. "a Slack token": safe to show, unlike what it matched. */
  readonly name: string;
  readonly pattern: RegExp;
}

/**
 * Shapes of credentials in committed text, for the Diff check: the
 * connections' own secret shapes (above), each with the body a real one
 * has, so code that merely checks a prefix (`startsWith("xoxb-")`) isn't
 * one, plus the common credentials of other services.
 */
export const CREDENTIAL_SHAPES: readonly CredentialShape[] = [
  { name: "a Slack token", pattern: /\bxox[a-z]-[A-Za-z0-9-]{10,}/ },
  { name: "a Slack app token", pattern: /\bxapp-\d-[A-Za-z0-9-]{10,}/ },
  { name: "an Anthropic key or token", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "a Google refresh token", pattern: /\b1\/\/[\w-]{20,}/ },
  { name: "a Google access token", pattern: /\bya29\.[\w-]{20,}/ },
  { name: "a Google client secret", pattern: /\bGOCSPX-[\w-]{20,}/ },
  { name: "a Telegram bot token", pattern: TELEGRAM_TOKEN_PATTERN },
  { name: "a GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/ },
  { name: "an AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "a Stripe secret key", pattern: /\b[sr]k_live_[0-9A-Za-z]{20,}/ },
  { name: "a private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

/** Anything shaped like a credential in text to show: a whole private key, a known key's shape, a bearer value, a value given to a token or key. */
const REDACTED_SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  ...CREDENTIAL_SHAPES.map(({ pattern }) => new RegExp(pattern.source, "g")),
  /\bsk-ant-[\w-]*/gi,
  /(?<=\b[Bb]earer\s+)(?!token\b)[\w.~+/=-]{8,}/g,
  /(?<=\b(?:x-api-key|api[_-]?key|token)["']?\s*[:=]\s*["']?)[\w.~+/=-]{8,}/gi,
];

/** A run of characters as long as a token. One without a digit is a name, such as a test's, or a rule drawn across the page. */
const LONG_RUN = /\b[A-Za-z0-9_-]{40,}\b/g;

/**
 * `text` with each of `values` (secrets the factory itself handed out)
 * replaced by "[redacted]", also as JSON or a URL would hold it, however
 * short it is. In one pass, the longest first, so a value within another
 * leaves no rest of it.
 */
export function redactValues(text: string, values: readonly string[]): string {
  const forms = new Set(values.flatMap((value) => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]));
  forms.delete("");
  if (forms.size === 0) return text;
  const longestFirst = [...forms].sort((a, b) => b.length - a.length);
  return text.replace(new RegExp(longestFirst.map((form) => form.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")).join("|"), "g"), "[redacted]");
}

/** True if anything in `text` is shaped like a credential, as `redactCredentials` sees one. A whole commit sha isn't one. */
export function hasCredentialShape(text: string): boolean {
  const plain = text.replace(/\b[0-9a-f]{40}\b/g, "sha");
  return redactCredentials(plain) !== plain;
}

/** `text` with every credential-looking value replaced by "[redacted]", for what an agent or a repo's own command printed. */
export function redactCredentials(text: string): string {
  const known = REDACTED_SHAPES.reduce((redacted, shape) => redacted.replace(shape, "[redacted]"), text);
  return known.replace(LONG_RUN, (run) => (/\d/.test(run) ? "[redacted]" : run));
}
