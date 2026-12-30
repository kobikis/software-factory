import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { createWorktree } from "@ai-hero/sandcastle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sandcastleGitDir, useSandcastleGit } from "./sandcastle-git.ts";
import { sandcastleSandbox } from "./sandcastle-sandbox.ts";

const folders: string[] = [];
beforeEach(() => vi.stubEnv("PATH", process.env.PATH));
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout;

async function repo(dir: string) {
  await mkdir(dir, { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "file.txt"), "one\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-q", "-m", "init");
}

async function clone() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "sf-sandcastle-git-")));
  folders.push(dir);
  await repo(dir);
  return dir;
}

/** What an agent may leave: a repo inside its worktree, recorded at its commit and then edited. */
async function leaveNestedRepo(worktree: string) {
  const inner = join(worktree, "vendor", "inner");
  await repo(inner);
  await git(worktree, "add", ".");
  await git(worktree, "commit", "-q", "-m", "work");
  await writeFile(join(inner, "file.txt"), "two\n");
}

describe("the git Sandcastle is given", () => {
  it("is put first on the PATH once, with the rest kept", async () => {
    const env = { PATH: ["/opt/bin", "/usr/bin"].join(delimiter) };
    await useSandcastleGit(env);
    await useSandcastleGit(env);
    expect(env.PATH).toBe([sandcastleGitDir(), "/opt/bin", "/usr/bin"].join(delimiter));
  });

  it("stops a sandbox from starting when it isn't there", async () => {
    await expect(useSandcastleGit({ PATH: "/usr/bin" }, "/no/such/folder")).rejects.toThrow(/ENOENT/);
  });

  it("passes every other command and argument on as given", async () => {
    const dir = await clone();
    await useSandcastleGit();
    await git(dir, "commit", "-q", "--allow-empty", "-m", "status * diff  'quoted' $HOME");
    expect(await git(dir, "log", "-1", "--format=%s")).toBe("status * diff  'quoted' $HOME\n");
    await writeFile(join(dir, "status"), "x\n");
    expect(await git(dir, "status", "--porcelain")).toBe("?? status\n");
    await expect(git(dir, "rev-parse", "--verify", "--quiet", "no-such-ref")).rejects.toMatchObject({ code: 1 });
  });

  it("has Sandcastle remove a worktree without looking into a repo inside it", async () => {
    const dir = await clone();
    const left = async (branch: string) => {
      const worktree = await createWorktree({ cwd: dir, branchStrategy: { type: "branch", branch } });
      await leaveNestedRepo(worktree.worktreePath);
      return worktree;
    };
    // What this is about: with plain git, Sandcastle looks, and finds the edit.
    const plain = await left("factory/plain");
    await plain.close();
    expect(existsSync(plain.worktreePath)).toBe(true);

    await useSandcastleGit();
    const guarded = await left("factory/guarded");
    await guarded.close();
    expect(existsSync(guarded.worktreePath)).toBe(false);
  });
});

describe("what a Run did so far, read on the host", () => {
  it("never looks into a repo inside the Run's worktree", async () => {
    const dir = await clone();
    const worktree = join(dir, ".sandcastle", "worktrees", "factory-run");
    await git(dir, "worktree", "add", "-q", "-b", "factory/run", worktree);
    await leaveNestedRepo(worktree);
    await writeFile(join(worktree, "file.txt"), "changed\n");

    const work = await sandcastleSandbox({ repoDir: async () => dir }).inspect!({ targetRepo: "acme/app", branch: "factory/run", baseBranch: "main" });

    expect(work.changedFiles).toEqual(["file.txt", "vendor/inner"]);
    expect(work.diff).toContain("+changed");
    expect(work.diff).toContain("+Subproject commit");
    expect(work.diff).not.toContain("-dirty");
  });
});
