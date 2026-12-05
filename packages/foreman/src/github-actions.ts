/**
 * The Assistant's GitHub actions (ADR-0015) as the factory checks and shows
 * them: a comment on an issue or pull request, or a new issue, field by
 * field, exactly as the Assistant gateway would post it. Plain values only,
 * so a browser bundle can use them too.
 *
 * Twins: GITHUB_TITLE_LIMIT, GITHUB_WRITE_TEXT_LIMIT, isGitHubRepo,
 * checkGitHubWrite, githubWriteTarget, githubWriteSummary and isGitHubLink
 * each have a twin in the assistant package's gateway-protocol.ts. Neither
 * side can import the other: the assistant package depends on this one, and
 * the gateway's process may load no package at all. Change both together.
 */
import type { AssistantGitHubWrite, AssistantOutboundAction } from "./ports/index.ts";

/** The longest issue title, as GitHub takes it. */
export const GITHUB_TITLE_LIMIT = 256;
/** The longest comment or issue text the Assistant may propose: short enough to show in full in one Slack or Telegram message beside its fields. */
export const GITHUB_WRITE_TEXT_LIMIT = 3000;

/** `owner/name` as GitHub spells them: an owner of letters, digits and hyphens; a name with dots and underscores too, never only dots; no path. */
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.+$)[A-Za-z0-9_.-]{1,100}$/;
/** Control characters, which a title never holds. */
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Control characters other than a line break or a tab, which a text never holds. */
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Whether `value` is a repo as `owner/name`, as GitHub spells them. */
export function isGitHubRepo(value: unknown): value is string {
  return typeof value === "string" && GITHUB_REPO.test(value);
}

/**
 * A GitHub write as the gateway would make it, checked field by field, or
 * nothing: never trimmed or cut, so what the owner approves is what is posted.
 */
export function checkGitHubWrite(value: unknown): AssistantGitHubWrite | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { op, repo, number, title, body } = value as Record<string, unknown>;
  if (!isGitHubRepo(repo)) return undefined;
  if (typeof body !== "string" || body.length > GITHUB_WRITE_TEXT_LIMIT || CONTROL_IN_TEXT.test(body)) return undefined;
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

/** What a write acts on, as the owner reads it: `owner/name#12` for a comment, the repo for a new issue. */
export function githubWriteTarget(write: AssistantGitHubWrite): string {
  return write.op === "comment" ? `${write.repo}#${write.number}` : write.repo;
}

/** A write's one line when the proposal gave none. */
export function githubWriteSummary(write: AssistantGitHubWrite): string {
  return write.op === "comment" ? `Comment on ${githubWriteTarget(write)}` : `Open an issue on ${write.repo}: ${write.title}`;
}

/**
 * A GitHub action as the owner sees it, from its checked write and the
 * proposal's one line (already cleaned), if any: the write decides the target
 * and the text, whatever else the report says. Twin: githubAction in the
 * assistant package's zone/outbound.ts, which the Assistant's process builds
 * before this checks it again.
 */
export function githubActionOf(write: AssistantGitHubWrite, summary: string | undefined): AssistantOutboundAction {
  return { kind: "create", target: githubWriteTarget(write), summary: summary ?? githubWriteSummary(write), body: write.body, github: write };
}

/**
 * Whether `value` is a link on github.com, and only there: https, no
 * credentials or port, nothing a URL parser would read differently, and no
 * character (space, `<`, `>`, `|`, `"`) that could end a link early where it
 * is shown. Every Surface shows a GitHub write's link only if it passes.
 */
export function isGitHubLink(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000 || /[\s<>|"\\]/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.hostname === "github.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.href === value &&
    url.pathname.length > 1
  );
}
