/**
 * The GitHub REST reads the Assistant gateway forwards for the Assistant
 * (README "GitHub for the Assistant"), each a GET path pattern under
 * api.github.com. Anything else is refused (`refused-api`), and anything but
 * a GET is refused (`refused-write`) whatever its path. Later lookups add
 * their paths here, one pattern each, anchored at both ends.
 */

export const GITHUB_READ_PATHS: readonly RegExp[] = [
  // Issue and pull request search (github_search).
  /^\/search\/issues$/,
];

/** Whether the gateway forwards a GET to this GitHub path. */
export function githubReadAllowed(path: string): boolean {
  return GITHUB_READ_PATHS.some((pattern) => pattern.test(path));
}
