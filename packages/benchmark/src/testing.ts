import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { CloneHost } from "@software-factory/agent-runner-sandcastle";
import type { TestRunRequest, TestRunResult } from "@software-factory/foreman";
import { ScriptedAgentRunner } from "@software-factory/foreman/fakes";

/** Made-up Target Repos on this disk, for the tests: no GitHub, no Docker. */

const roots: string[] = [];

/** A new temp folder, by its real path. */
export async function tempFolder(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sf-benchmark-cli-test-")));
  roots.push(root);
  return root;
}

export async function removeTempFolders(): Promise<void> {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

/** Plain git, as the owner would run it, with nothing of the code under test. */
export async function git(dir: string, ...args: string[]): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const { stdout } = await promisify(execFile)("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], { cwd: dir, env });
  return stdout.trim();
}

export async function writeFiles(dir: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

/** Commits the files on the branch checked out in `dir`, and gives the commit's SHA. */
export async function commit(dir: string, message: string, files: Readonly<Record<string, string>>): Promise<string> {
  await writeFiles(dir, files);
  await git(dir, "add", "--all");
  await git(dir, "commit", "--quiet", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** The files of the example repo at the starting commit: its test passes, and it greets nobody by name. */
export const EXAMPLE_FILES = {
  "greet.sh": "echo Hello\n",
  "test.sh": "sh greet.sh | grep -q Hello\n",
};

/** The files a task adds to it: what Onboarding would have. */
export const ADDED_FILES = {
  "docs/agents/issue-tracker.md": "# Issue tracker\n",
  "docs/agents/agent-map.md": "# Agent map\n",
  "docs/agents/run-recipe.md": "# Run Recipe\n\n## Boot\n\n```sh\nsh greet.sh\n```\n\n## Health check\n\nIt prints Hello.\n\n## Test\n\n```sh\nsh test.sh\n```\n",
};

/** The command that runs the example task's hidden test, and the test. */
export const HIDDEN_TEST = { path: "hidden/greeting.sh", command: "sh hidden/greeting.sh", text: "sh greet.sh Ada | grep 'Hello Ada' || { echo no greeting for Ada; exit 1; }\n" };

export interface ExampleRepo {
  /** The folder standing in for the repo on GitHub, or the owner's own folder. */
  readonly folder: string;
  readonly startingCommit: string;
  readonly realChange: string;
}

/** `acme/example-app`: a first commit, the starting commit, the real change and one more after it. */
export async function exampleRepo(root: string, change: Readonly<Record<string, string>> = { "greet.sh": "echo Hello $1\n" }): Promise<ExampleRepo> {
  const folder = join(root, "example-app");
  await mkdir(folder, { recursive: true });
  await git(folder, "init", "--quiet", "-b", "main");
  await commit(folder, "Start", { "README.md": "# Example\n" });
  const startingCommit = await commit(folder, "Say hello", EXAMPLE_FILES);
  const realChange = await commit(folder, "Greet visitors by name", change);
  await commit(folder, "Later work", { "later.md": "Later.\n" });
  return { folder, startingCommit, realChange };
}

/** A host whose `gh repo clone <repo> <dir>` clones from `repos`' folders. Any other command, or an unknown repo, fails. */
export function fakeGitHub(repos: Readonly<Record<string, string>>): CloneHost & { readonly clones: string[] } {
  const clones: string[] = [];
  return {
    clones,
    async exists(path) {
      return git(path, "rev-parse", "--git-dir").then(
        () => true,
        () => false,
      );
    },
    async exec(command, args) {
      const [repo = "", dir = ""] = args.slice(2);
      const folder = repos[repo];
      if (command !== "gh" || args[0] !== "repo" || args[1] !== "clone" || folder === undefined) throw new Error(`gh: Could not resolve to a Repository with the name '${repo}'.`);
      clones.push(repo);
      await mkdir(dirname(dir), { recursive: true });
      await git(dirname(dir), "clone", "--quiet", folder, dir);
      await git(dir, "remote", "set-url", "origin", folder);
    },
  };
}

/** The task's page as the owner writes it, made up from the example repo. */
export function taskPage(repo: Pick<ExampleRepo, "startingCommit" | "realChange">, parts: { targetRepo?: string; hidden?: string; hiddenCommand?: string; added?: Readonly<Record<string, string>> } = {}): string {
  const file = (path: string, text: string) => `### \`${path}\`\n\n\`\`\`\`\n${text}\`\`\`\``;
  return [
    "# Greet visitors by name",
    `- Target Repo: ${parts.targetRepo ?? "acme/example-app"}\n- Starting commit: ${repo.startingCommit}\n- Real change: ${repo.realChange}`,
    "## Request\n\nGreet a visitor by the name they give.",
    `## Hidden tests\n\n### Command\n\n\`\`\`sh\n${parts.hiddenCommand ?? HIDDEN_TEST.command}\n\`\`\``,
    file(HIDDEN_TEST.path, parts.hidden ?? HIDDEN_TEST.text),
    "## Added files",
    ...Object.entries(parts.added ?? ADDED_FILES).map(([path, text]) => file(path, text)),
    "",
  ].join("\n\n");
}

/**
 * The scripted agent runner, whose test runs really run: the command, with
 * `sh`, in a throwaway checkout of the branch in the clone. `goes` decides a
 * run's result instead, as a sandbox that didn't start would.
 */
export class HostTestRunner extends ScriptedAgentRunner {
  readonly #clone: (targetRepo: string) => Promise<string>;
  /** A run's result without running it; undefined runs it. */
  goes: (request: TestRunRequest) => TestRunResult | undefined = () => undefined;

  constructor(clone: (targetRepo: string) => Promise<string>) {
    super();
    this.#clone = clone;
  }

  override async runTests(request: TestRunRequest, onResult: (result: TestRunResult) => Promise<void>): Promise<void> {
    await super.runTests(request, onResult);
    const index = this.testRuns.length - 1;
    void (this.goes(request) === undefined ? this.#run(request) : Promise.resolve(this.goes(request)!)).then((result) => this.finishTests(result, index));
  }

  async #run(request: TestRunRequest): Promise<TestRunResult> {
    const clone = await this.#clone(request.targetRepo);
    const checkout = join(await tempFolder(), "checkout");
    await git(clone, "worktree", "add", "--quiet", "-b", request.testBranch, checkout, request.branch);
    try {
      return await promisify(execFile)("sh", ["-c", `(${request.test.command}) 2>&1`], { cwd: checkout }).then(
        ({ stdout }) => ({ outcome: "passed", output: stdout }) as const,
        (error: { stdout: string }) => ({ outcome: "failed", output: error.stdout }) as const,
      );
    } finally {
      await git(clone, "worktree", "remove", "--force", checkout);
      await git(clone, "branch", "--quiet", "-D", request.testBranch);
    }
  }
}
