import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { localClones, type CloneHost } from "@software-factory/agent-runner-sandcastle";
import { LOCAL_REPO_PREFIX, type RepoHost } from "@software-factory/foreman";
import { GitLocalRepos, LocalRepoHost } from "@software-factory/repo-git";
import { commitOnto, git, hasCommit, tryGit } from "./git.ts";
import type { BenchmarkTask } from "./task.ts";

/** The task itself is wrong, as opposed to something that kept it from being looked at (no network, no Docker). */
export class TaskProblem extends Error {
  override readonly name = "TaskProblem";
}

/** Which commit a copy is made at. Only `check` makes one of the real change. */
export type CopyOf = "starting commit" | "real change";

/** A task's repo as a side gets it: a Local repo, whose `main` is the commit it is made at with the task's files added. */
export interface TaskCopy {
  /** Its Local repo's name. The same for every side, so they share one sandbox image. */
  readonly targetRepo: string;
  /** The Local repo's folder, which plays the owner's: a Delivered branch lands here. */
  readonly folder: string;
  /** The clone of it that the agent runner works in, under the Benchmark's repos folder. */
  readonly clone: string;
  /** `main`'s commit, where a side starts. The same every time for the same task. */
  readonly commit: string;
}

export interface TaskCopies {
  /** The task's copy, made afresh: what an earlier side left of it is removed first. Rejects with a TaskProblem when the task's commits don't fit its repo. */
  make(task: BenchmarkTask, at: CopyOf): Promise<TaskCopy>;
  /** Removes the copy, its folder and its clone. */
  remove(copy: TaskCopy): Promise<void>;
  /** The copies as Local repos, for the agent runner's `localRepoClones` and a Foreman's ports. No GitHub adapter is behind them. */
  readonly localRepos: GitLocalRepos;
  readonly repoHost: RepoHost;
}

export interface TaskCopiesOptions {
  /** The Benchmark's state folder. Copies' folders go in `folders/`, their clones in `repos/`, and the Target Repos' clones they come from in `sources/`. */
  readonly dataDir: string;
  /** `FACTORY_LOCAL_REPOS_ROOT`, for a task whose Target Repo is a Local repo. It is only read. */
  readonly localReposRoot?: string | undefined;
  /** What `~` means in it. Default: the owner's home folder. */
  readonly home?: string;
  /** Clones a GitHub repo; tests stand in a fake. Default: `gh repo clone`. */
  readonly host?: CloneHost;
}

/** Real changes' copies, apart from every task's own: no task's name starts with `_`. */
const REAL_CHANGES = "_real-change";
/** Where the starting commit arrives in a new copy, before `main` is made on it. */
const ARRIVED = "refs/arrived";

export function taskCopies(options: TaskCopiesOptions): TaskCopies {
  const folders = join(options.dataDir, "folders");
  const repos = join(options.dataDir, "repos");
  const sources = join(options.dataDir, "sources");
  const home = options.home ?? homedir();
  const localRepos = new GitLocalRepos({ root: folders, home, reposDir: repos });
  const ownersRepos = new GitLocalRepos({ root: options.localReposRoot, home, reposDir: sources });
  const sourceClone = localClones(sources, options.host, (targetRepo) => ownersRepos.clone(targetRepo));

  /** The Benchmark's own clone of the task's Target Repo, with both its commits in it. */
  async function sourceOf(task: BenchmarkTask): Promise<string> {
    const source = await sourceClone(task.targetRepo);
    for (const [field, sha] of [["Starting commit", task.startingCommit], ["Real change", task.realChange]] as const) {
      if (await hasCommit(source, sha)) continue;
      await git(source, ["fetch", "--quiet", "origin"]);
      if (await hasCommit(source, sha)) continue;
      // One no branch reaches, such as a pull request's own commit.
      const fetched = await tryGit(source, ["fetch", "--quiet", "origin", sha]);
      if (!(await hasCommit(source, sha))) throw new TaskProblem(`${field} ${sha} isn't in ${task.targetRepo}: git said ${JSON.stringify(fetched.stderr.trim().split("\n")[0])}.`);
    }
    if ((await tryGit(source, ["merge-base", "--is-ancestor", task.startingCommit, task.realChange])).code !== 0) {
      throw new TaskProblem(`Real change ${task.realChange} doesn't build on the starting commit ${task.startingCommit}.`);
    }
    return source;
  }

  const places = (task: BenchmarkTask, at: CopyOf) => {
    const path = at === "starting commit" ? task.id : `${REAL_CHANGES}/${task.id}`;
    return { targetRepo: `${LOCAL_REPO_PREFIX}${path}`, folder: join(folders, path), clone: join(repos, "local", path) };
  };

  return {
    localRepos,
    repoHost: new LocalRepoHost({ repoDir: (targetRepo) => localRepos.clone(targetRepo), localRepos }),
    async make(task, at) {
      const source = await sourceOf(task);
      const { targetRepo, folder, clone } = places(task, at);
      await removeFolders(folder, clone);
      await mkdir(folder, { recursive: true });
      await git(folder, ["init", "--quiet", "--template=", "--initial-branch=main"]);
      const sha = at === "starting commit" ? task.startingCommit : task.realChange;
      // A fetch by SHA brings that commit's history alone. A clone of a local folder would copy every object, the real change with them.
      await git(folder, ["-c", "protocol.version=2", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", source, `${sha}:${ARRIVED}`]);
      const commit = await commitOnto(folder, sha, task.addedFiles, "Add the agent docs and the sandbox setup");
      await git(folder, ["update-ref", "refs/heads/main", commit]);
      await git(folder, ["update-ref", "-d", ARRIVED]);
      await git(folder, ["reset", "--quiet", "--hard"]);
      if (at === "starting commit") await assertHoldsOnly(folder, commit, task.realChange);
      await localRepos.clone(targetRepo);
      if (at === "starting commit") await assertHoldsOnly(clone, commit, task.realChange);
      return { targetRepo, folder, clone, commit };
    },
    remove: (copy) => removeFolders(copy.folder, copy.clone),
  };
}

async function removeFolders(...folders: readonly string[]): Promise<void> {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
}

/** Stops a copy that holds any commit besides `commit`'s own history, the real change above all, from ever reaching a side. */
async function assertHoldsOnly(dir: string, commit: string, realChange: string): Promise<void> {
  const history = new Set((await git(dir, ["rev-list", commit])).trim().split("\n"));
  const objects = await git(dir, ["cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)"]);
  const other = objects.split("\n").find((line) => line.startsWith("commit ") && !history.has(line.slice("commit ".length)));
  if (other !== undefined || (await hasCommit(dir, realChange))) {
    throw new Error(`The copy in ${dir} holds a commit that isn't in the starting commit's history, so no side may have it.`);
  }
}
