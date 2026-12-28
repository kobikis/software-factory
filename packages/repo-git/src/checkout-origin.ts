import { execFileSync } from "node:child_process";
import { githubRepoOf } from "./git-local-repos.ts";

/**
 * `owner/name` of the GitHub repo that `folder` is in a checkout of, by its
 * `origin`, or undefined when it has no origin, or one that isn't on GitHub.
 * Reads the checkout's git config only: nothing is fetched.
 */
export function checkoutGithubRepo(folder: string): string | undefined {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
  try {
    return githubRepoOf(execFileSync("git", ["remote", "get-url", "origin"], { cwd: folder, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return undefined;
  }
}
