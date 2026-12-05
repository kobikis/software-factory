/**
 * The GitHub REST reads the Assistant gateway forwards for the Assistant
 * (README "GitHub for the Assistant"), each a GET path pattern under
 * api.github.com. Anything else is refused (`refused-api`), and anything but
 * a GET is refused (`refused-write`) whatever its path. Later lookups add
 * their paths here, one pattern each, anchored at both ends.
 */

import { GITHUB_NAME_PATTERN, GITHUB_OWNER_PATTERN } from "../gateway-protocol.ts";

/** `/repos/<owner>/<name>`: a repo as `isGitHubRepo` takes it. */
const REPO = String.raw`\/repos\/${GITHUB_OWNER_PATTERN}\/${GITHUB_NAME_PATTERN}`;
/** An issue or pull request number. */
const NUMBER = String.raw`[1-9][0-9]*`;
/** A commit, by its full SHA: a ref with slashes would make the path ambiguous, so a branch is resolved to its commit first. */
const SHA = String.raw`[0-9a-f]{40}`;
const repoPath = (rest: string) => new RegExp(`^${REPO}${rest}$`);

export const GITHUB_READ_PATHS: readonly RegExp[] = [
  // Issue and pull request search (github_search).
  /^\/search\/issues$/,
  // An issue or pull request, its comments, and a pull request's own facts and reviews (github_read).
  repoPath(`\\/issues\\/${NUMBER}`),
  repoPath(`\\/issues\\/${NUMBER}\\/comments`),
  repoPath(`\\/pulls\\/${NUMBER}`),
  repoPath(`\\/pulls\\/${NUMBER}\\/reviews`),
  // A pull request's changed files, by name (github_read).
  repoPath(`\\/pulls\\/${NUMBER}\\/files`),
  // The latest commit on a branch or tag (`?sha=<ref>&per_page=1`), a commit's check runs, its combined commit status and its workflow runs (github_ci, and github_read's check summary).
  repoPath(`\\/commits`),
  repoPath(`\\/commits\\/${SHA}\\/check-runs`),
  repoPath(`\\/commits\\/${SHA}\\/status`),
  repoPath(`\\/actions\\/runs`),
  // A file or folder listing, at the default branch or `?ref=` (github_file). The gateway already refuses dot segments and encoded slashes.
  repoPath(`\\/contents(?:\\/[^/]+)*`),
];

/** Whether the gateway forwards a GET to this GitHub path. */
export function githubReadAllowed(path: string): boolean {
  return GITHUB_READ_PATHS.some((pattern) => pattern.test(path));
}

/**
 * GitHub's notifications, which the gateway forwards with the notifications
 * token (a classic token with only the `notifications` scope) and never with
 * the main token; the notifications token goes nowhere else. GETs only, like
 * every GitHub read.
 */
export const GITHUB_NOTIFICATION_PATHS: readonly RegExp[] = [
  // The owner's unread notifications (github_notifications, the heartbeat).
  /^\/notifications$/,
];

/** Whether this GitHub path is a notifications read, which goes out with the notifications token. */
export function githubNotificationsPath(path: string): boolean {
  return GITHUB_NOTIFICATION_PATHS.some((pattern) => pattern.test(path));
}
