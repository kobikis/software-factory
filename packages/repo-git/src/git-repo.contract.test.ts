import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vitest";
import { repoContract } from "@software-factory/foreman/testing";
import { git, GitRepo } from "./index.ts";

// Real git in temp dirs: a bare "origin" stands in for GitHub, and the Target
// Repo's clone lives under a repos dir as `owner/name`, as localClones makes it.

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

repoContract(
  "GitRepo",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "sf-repo-git-"));
    roots.push(root);
    const origin = join(root, "origin.git");
    const targetRepo = "kobikis/example-app";
    const clone = join(root, "repos", targetRepo);
    await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
    const seed = join(root, "seed");
    await git(root, ["clone", "--quiet", origin, seed]);
    await writeFile(join(seed, "README.md"), "# Example app\n");
    await git(seed, ["add", "-A"]);
    await git(seed, [...IDENTITY, "commit", "--quiet", "-m", "Initial commit"]);
    await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
    await git(root, ["clone", "--quiet", origin, clone]);

    let worktrees = 0;
    return {
      repo: new GitRepo({ repoDir: async (repo) => join(root, "repos", repo) }),
      targetRepo,
      defaultBranch: "main",
      async commit(branch, subject, files, base) {
        // main moves upstream, as when someone merges on GitHub; other branches are a Run's local work.
        const onMain = branch === "main";
        const dir = onMain ? seed : join(root, `worktree-${++worktrees}`);
        if (onMain) await git(seed, ["pull", "--quiet", "--ff-only", "origin", "main"]);
        else if (await hasBranch(clone, branch)) {
          await git(clone, ["worktree", "add", "--quiet", dir, branch]);
        } else {
          const from = base === "main" ? "origin/main" : base;
          if (base === "main") await git(clone, ["fetch", "--quiet", "origin"]);
          await git(clone, ["worktree", "add", "--quiet", "-b", branch, dir, from]);
        }
        for (const [path, content] of Object.entries(files)) {
          await mkdir(dirname(join(dir, path)), { recursive: true });
          await writeFile(join(dir, path), content);
        }
        await git(dir, ["add", "-A"]);
        await git(dir, [...IDENTITY, "commit", "--quiet", "-m", subject]);
        const sha = (await git(dir, ["rev-parse", "HEAD"])).trim();
        if (onMain) await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
        else await git(clone, ["worktree", "remove", dir]);
        return sha;
      },
    };
  },
  { timeout: 20_000 },
);

function hasBranch(dir: string, branch: string): Promise<boolean> {
  return git(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}
