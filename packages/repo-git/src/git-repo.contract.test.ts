import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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

describe("GitRepo deleting an Order's branches", () => {
  it("removes a worktree kept on one of them (a Run's sandbox worktree), deletes the branches locally, and leaves origin's alone", { timeout: 20_000 }, async () => {
    const { root, origin, clone, kept } = await cloneWithKeptWorktree();
    const repo = new GitRepo({ repoDir: async (name) => join(root, "repos", name) });

    const outcome = await repo.deleteBranches("kobikis/example-app", "factory/order-1");

    expect([...outcome.deleted].sort()).toEqual(["factory/order-1/integration", "factory/order-1/ticket-1"]);
    expect(outcome.failed).toEqual([]);
    expect(existsSync(kept)).toBe(false);
    expect(await git(clone, ["worktree", "list", "--porcelain"])).not.toContain("ticket-1");
    expect(await hasBranch(clone, "factory/order-1/ticket-1")).toBe(false);
    expect(await hasBranch(clone, "factory/order-1/integration")).toBe(false);
    expect(await hasBranch(origin, "factory/order-1/integration")).toBe(true);
    expect(await hasBranch(clone, "main")).toBe(true);
  });

  it("does it holding the clone's lock, the one Runs hold to make and remove their worktrees", { timeout: 20_000 }, async () => {
    const { root, clone, kept } = await cloneWithKeptWorktree();
    const seen: { readonly at: "acquired" | "released"; readonly clone: string; readonly kept: boolean }[] = [];
    const locks = {
      async acquire(dir: string) {
        seen.push({ at: "acquired", clone: dir, kept: existsSync(kept) });
        return () => seen.push({ at: "released", clone: dir, kept: existsSync(kept) });
      },
    };
    const repo = new GitRepo({ repoDir: async (name) => join(root, "repos", name), locks });

    await repo.deleteBranches("kobikis/example-app", "factory/order-1");

    expect(seen).toEqual([
      { at: "acquired", clone, kept: true },
      { at: "released", clone, kept: false },
    ]);
  });
});

describe("GitRepo committing the Foreman's own files", () => {
  it("signs the commit off in the factory's own name, as its author, for repos that ask for a sign-off", { timeout: 20_000 }, async () => {
    const { root, clone } = await cloneWithKeptWorktree();
    const repo = new GitRepo({ repoDir: async (name) => join(root, "repos", name) });
    const change = { branch: "factory/order-1/lesson-1", message: "Add a lesson: one", files: { "CLAUDE.md": "# App\n" } };

    const commit = await repo.commitFiles("kobikis/example-app", change);

    expect(commit.subject).toBe("Add a lesson: one");
    const [subject, author, signedOff] = (await git(clone, ["log", "-1", "--format=%s%n%an <%ae>%n%(trailers:key=Signed-off-by,valueonly)", change.branch])).split("\n");
    expect(subject).toBe("Add a lesson: one");
    expect(author).toBe("Software Factory <factory@software-factory.invalid>");
    expect(signedOff).toBe(author);
  });
});

/** A Target Repo's clone with an Order's Integration Branch and a Ticket branch that a kept sandbox worktree has checked out, with uncommitted work. */
async function cloneWithKeptWorktree() {
  const root = await mkdtemp(join(tmpdir(), "sf-repo-git-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const clone = join(root, "repos", "kobikis", "example-app");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const seed = join(root, "seed");
  await git(root, ["clone", "--quiet", origin, seed]);
  await writeFile(join(seed, "README.md"), "# Example app\n");
  await git(seed, ["add", "-A"]);
  await git(seed, [...IDENTITY, "commit", "--quiet", "-m", "Initial commit"]);
  await git(seed, ["push", "--quiet", "origin", "HEAD:main", "HEAD:factory/order-1/integration"]);
  await git(root, ["clone", "--quiet", origin, clone]);
  await git(clone, ["branch", "--no-track", "factory/order-1/integration", "origin/main"]);
  const kept = join(clone, ".sandcastle", "worktrees", "ticket-1");
  await git(clone, ["worktree", "add", "--quiet", "-b", "factory/order-1/ticket-1", kept, "origin/main"]);
  await writeFile(join(kept, "half-done.ts"), "uncommitted\n");
  return { root, origin, clone, kept };
}

function hasBranch(dir: string, branch: string): Promise<boolean> {
  return git(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}
