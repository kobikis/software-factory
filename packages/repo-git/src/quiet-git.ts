import { execFile } from "node:child_process";
import { dirname } from "node:path";

/** Who the factory's own commits are by. */
export const FACTORY_IDENTITY = {
  GIT_AUTHOR_NAME: "Software Factory",
  GIT_AUTHOR_EMAIL: "factory@software-factory.invalid",
  GIT_COMMITTER_NAME: "Software Factory",
  GIT_COMMITTER_EMAIL: "factory@software-factory.invalid",
};

/** The Developer Certificate of Origin's line for a commit the factory wrote itself. Never the owner's name: that is theirs to give. */
export const FACTORY_SIGN_OFF = `Signed-off-by: ${FACTORY_IDENTITY.GIT_AUTHOR_NAME} <${FACTORY_IDENTITY.GIT_AUTHOR_EMAIL}>`;

/** None of the owner's or the repo's hooks, no signing, no clean-up in the background. */
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];

export interface QuietGitOptions {
  readonly env?: Readonly<Record<string, string>>;
  /** What git reads from its stdin. */
  readonly input?: string;
}

export interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs git in `dir` only, on work an agent left: nothing of the owner's or
 * the repo's runs with it, no repo above `dir` is found, and no GIT_*
 * variable leaks in. Never rejects for a non-zero exit.
 */
export function tryQuietGit(dir: string, args: readonly string[], options: QuietGitOptions = {}): Promise<GitResult> {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
  return new Promise((done, fail) => {
    const child = execFile(
      "git",
      [...QUIET, ...args],
      { cwd: dir, env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_CEILING_DIRECTORIES: dirname(dir), ...options.env }, maxBuffer: 256 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") fail(error);
        else done({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

/** The same, giving git's stdout, and rejecting with git's reason when it fails. */
export async function quietGit(dir: string, args: readonly string[], options: QuietGitOptions = {}): Promise<string> {
  const result = await tryQuietGit(dir, args, options);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed (exit ${result.code}): ${result.stderr.trim()}`);
  return result.stdout;
}
