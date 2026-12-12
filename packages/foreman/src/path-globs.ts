/**
 * Repo-relative path globs: the one glob rule the factory reads everywhere,
 * in the permission profiles (roles.ts), the Diff check (which the
 * finish-check hook bundles, finish-check-hook-script.ts), Lens areas and a
 * Ticket's touches (touches.ts).
 *
 * - A leading `./` is dropped, and a trailing `/` means everything under it.
 * - `*` matches any characters within one folder, `?` exactly one.
 * - `**` as a whole segment (`**`, `src/**`, `**\/x.py`) spans folders;
 *   anywhere else it is a `*`.
 * - Every other character is literal, and matching is case-sensitive.
 */

/** One piece of a glob, as `globTokens` reads it. */
export type GlobToken =
  | { readonly kind: "char"; readonly char: string }
  /** `*`: any characters within one folder, none included. */
  | { readonly kind: "star" }
  /** `?`: one character within a folder. */
  | { readonly kind: "one" }
  /** `**` at the end: anything at all, nothing included. */
  | { readonly kind: "rest" }
  /** `**\/`: nothing, or any folders. */
  | { readonly kind: "folders" };

/** A glob as the rule reads it: no leading "./", and a trailing "/" means everything under it. */
export function normalizeGlob(glob: string): string {
  let path = glob.trim().replace(/^(\.\/)+/, "");
  if (path.endsWith("/")) path = `${path}**`;
  return path;
}

/** The glob's pieces, normalized. */
export function globTokens(glob: string): GlobToken[] {
  const pattern = normalizeGlob(glob);
  const tokens: GlobToken[] = [];
  let index = 0;
  while (index < pattern.length) {
    const atSegmentStart = index === 0 || pattern[index - 1] === "/";
    if (pattern.startsWith("**", index) && atSegmentStart && (index + 2 === pattern.length || pattern[index + 2] === "/")) {
      tokens.push(index + 2 === pattern.length ? { kind: "rest" } : { kind: "folders" });
      index += index + 2 === pattern.length ? 2 : 3;
      continue;
    }
    const char = pattern[index]!;
    if (char === "*") {
      while (pattern[index + 1] === "*") index += 1;
      tokens.push({ kind: "star" });
    } else tokens.push(char === "?" ? { kind: "one" } : { kind: "char", char });
    index += 1;
  }
  return tokens;
}

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function globPattern(glob: string): RegExp {
  const source = globTokens(glob)
    .map((token) => {
      switch (token.kind) {
        case "char":
          return token.char.replace(REGEX_SPECIAL, "\\$&");
        case "star":
          return "[^/]*";
        case "one":
          return "[^/]";
        case "rest":
          return ".*";
        case "folders":
          return "(?:[^/]+/)*";
      }
    })
    .join("");
  return new RegExp(`^${source}$`);
}

/** Whether `path` matches any of the globs. */
export function pathMatchesAny(path: string, globs: readonly string[]): boolean {
  return globs.some((glob) => globPattern(glob).test(path));
}
