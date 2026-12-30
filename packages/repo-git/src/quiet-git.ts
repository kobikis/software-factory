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

/** None of the owner's or the repo's hooks, no signing, no clean-up in the background, and nothing asked of a repo inside the repo. */
const QUIET = [
  ...["core.hooksPath=/dev/null", "core.fsmonitor=false", "commit.gpgsign=false", "gc.auto=0", "maintenance.auto=false"],
  ...["diff.submodule=short", "status.submoduleSummary=false", "submodule.recurse=false", "fetch.recurseSubmodules=false"],
].flatMap((setting) => ["-c", setting]);

/**
 * git's arguments for a command that looks at a work tree: a repo inside it
 * is compared by the commit it has checked out alone. Said as a flag, which
 * nothing the work tree holds can overrule.
 */
function outerRepoOnly(args: readonly string[]): readonly string[] {
  // Past `-c name=value`, the only thing callers put before the command.
  let at = 0;
  while (args[at] === "-c") at += 2;
  const command = args[at];
  return command === "status" || command === "diff" ? [...args.slice(0, at + 1), "--ignore-submodules=dirty", ...args.slice(at + 1)] : args;
}

/** What git and its helpers need of the factory's environment. Everything else, the factory's own secrets above all, stays with the factory. */
const PASSED_ON =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|TZ|XDG_\w+|DEVELOPER_DIR|SDKROOT|__CF_USER_TEXT_ENCODING|SSH_AUTH_SOCK|SSL_CERT_FILE|SSL_CERT_DIR|(https?|all|no)_proxy)$/i;

/** The same for a command that reaches a repo's host, which may sign in through gh or the owner's own ssh command. */
const PASSED_ON_TO_REMOTES = /^(GH_TOKEN|GITHUB_TOKEN|GH_HOST|GH_CONFIG_DIR|GIT_SSH|GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS)$/;
const REMOTE_COMMANDS: readonly string[] = ["clone", "fetch", "ls-remote", "push"];

function gitEnv(args: readonly string[]): NodeJS.ProcessEnv {
  const remote = args.some((arg) => REMOTE_COMMANDS.includes(arg));
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name) || (remote && PASSED_ON_TO_REMOTES.test(name)))) as NodeJS.ProcessEnv;
}

export interface QuietGitOptions {
  readonly env?: Readonly<Record<string, string>>;
  /** The most output read, in bytes; past it, the command fails. */
  readonly maxBuffer?: number;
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
 * the repo's runs with it, no repo above `dir` is found, a repo inside it is
 * never looked into, and of the factory's environment it gets only what git
 * needs. Never rejects for a non-zero exit.
 */
export function tryQuietGit(dir: string, args: readonly string[], options: QuietGitOptions = {}): Promise<GitResult> {
  return new Promise((done, fail) => {
    const child = execFile(
      "git",
      [...QUIET, ...outerRepoOnly(args)],
      { cwd: dir, env: { ...gitEnv(args), GIT_TERMINAL_PROMPT: "0", GIT_CEILING_DIRECTORIES: dirname(dir), ...options.env }, maxBuffer: options.maxBuffer ?? 256 * 1024 * 1024 },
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
