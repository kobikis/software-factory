/**
 * Repo-relative path globs, shared by the permission profiles (roles.ts) and
 * the Diff check, which the finish-check hook bundles (finish-check-hook-script.ts).
 */

/** Whether `path` matches any of the globs: a double star spans folders, a single star stays within one folder. */
export function pathMatchesAny(path: string, globs: readonly string[]): boolean {
  return globs.some((glob) => globPattern(glob).test(path));
}

function globPattern(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!;
    if (glob.startsWith("**/", index)) {
      pattern += "(?:.*/)?";
      index += 2;
    } else if (glob.startsWith("**", index)) {
      pattern += ".*";
      index += 1;
    } else if (char === "*") pattern += "[^/]*";
    else pattern += char.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}$`);
}
