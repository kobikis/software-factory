import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { conflictMergeCommand } from "./index.ts";

// The host hook a conflict pass's worktree starts with, run as Sandcastle runs it: by the shell, in the worktree.

const exec = promisify(execFile);
const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
const git = async (cwd: string, ...args: string[]) => (await exec("git", [...IDENTITY, ...args], { cwd })).stdout;

/** A clone whose Ticket branch is checked out in a worktree, and whose Integration Branch has `landed` on top of where the Ticket left it. */
async function worktree(own: Record<string, string>, landed: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "sf-conflict-merge-"));
  roots.push(root);
  const clone = join(root, "clone");
  await exec("git", ["init", "--quiet", "--initial-branch=main", clone]);
  await writeFile(join(clone, "README.md"), "# App\n");
  await git(clone, "add", "-A");
  await git(clone, "commit", "--quiet", "-m", "Initial commit");
  await git(clone, "branch", "factory/order-1/integration");
  const commitOn = async (branch: string, files: Record<string, string>) => {
    await git(clone, "checkout", "--quiet", branch);
    for (const [path, content] of Object.entries(files)) await writeFile(join(clone, path), content);
    await git(clone, "add", "-A");
    await git(clone, "commit", "--quiet", "-m", `Work on ${branch}`);
  };
  await git(clone, "branch", "factory/order-1/ticket-2", "factory/order-1/integration");
  await commitOn("factory/order-1/ticket-2", own);
  await commitOn("factory/order-1/integration", landed);
  await git(clone, "checkout", "--quiet", "main");
  const dir = join(root, "worktree");
  await git(clone, "worktree", "add", "--quiet", dir, "factory/order-1/ticket-2");
  const hook = () => exec("sh", ["-c", conflictMergeCommand("factory/order-1/integration")], { cwd: dir });
  return { dir, hook };
}

describe("a conflict pass's merge hook", () => {
  it("leaves a conflicting merge in progress, its conflicts in place", async () => {
    const { dir, hook } = await worktree({ "CLAUDE.md": "# Mine\n" }, { "CLAUDE.md": "# Theirs\n" });

    await hook();

    expect((await git(dir, "diff", "--name-only", "--diff-filter=U")).trim()).toBe("CLAUDE.md");
    expect(await readFile(join(dir, "CLAUDE.md"), "utf8")).toContain("<<<<<<<");
    expect((await git(dir, "rev-parse", "-q", "--verify", "MERGE_HEAD")).trim()).not.toBe("");
  });

  it("stages a clean merge without committing it", async () => {
    const { dir, hook } = await worktree({ "a.ts": "mine\n" }, { "b.ts": "theirs\n" });
    const before = (await git(dir, "rev-parse", "HEAD")).trim();

    await hook();

    expect((await git(dir, "rev-parse", "HEAD")).trim()).toBe(before);
    expect(existsSync(join(dir, "b.ts"))).toBe(true);
    expect((await git(dir, "rev-parse", "-q", "--verify", "MERGE_HEAD")).trim()).not.toBe("");
  });

  it("leaves a merge already in progress (a kept worktree) as it is", async () => {
    const { dir, hook } = await worktree({ "CLAUDE.md": "# Mine\n" }, { "CLAUDE.md": "# Theirs\n" });
    await hook();
    await writeFile(join(dir, "CLAUDE.md"), "# Both\n");

    await hook();

    expect(await readFile(join(dir, "CLAUDE.md"), "utf8")).toBe("# Both\n");
  });

  it("fails when the merge can't start at all", async () => {
    const { dir } = await worktree({ "a.ts": "mine\n" }, { "b.ts": "theirs\n" });

    await expect(exec("sh", ["-c", conflictMergeCommand("factory/order-1/no-such-branch")], { cwd: dir })).rejects.toThrow();
  });
});
