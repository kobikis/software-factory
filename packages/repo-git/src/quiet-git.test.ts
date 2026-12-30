import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { quietGit } from "./index.ts";

const folders: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const plainGit = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout;

async function repo(dir: string) {
  await mkdir(dir, { recursive: true });
  await plainGit(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "file.txt"), "one\n");
  await plainGit(dir, "add", ".");
  await plainGit(dir, "commit", "-q", "-m", "init");
}

/** A repo with another inside it, recorded at its commit and then edited. */
async function nested() {
  const outer = await mkdtemp(join(tmpdir(), "sf-quiet-git-"));
  folders.push(outer);
  const inner = join(outer, "vendor", "inner");
  await repo(inner);
  await repo(outer);
  await writeFile(join(inner, "file.txt"), "two\n");
  return { outer, inner };
}

describe("git on work an agent left", () => {
  it("never looks into a repo inside the repo, whatever that repo's settings ask for", async () => {
    const { outer } = await nested();
    await writeFile(join(outer, ".gitmodules"), '[submodule "inner"]\n\tpath = vendor/inner\n\turl = ./inner\n\tignore = none\n');
    await plainGit(outer, "add", ".gitmodules");
    await plainGit(outer, "commit", "-q", "-m", "modules");
    // What this is about: plain git does look.
    expect(await plainGit(outer, "status", "--porcelain")).toBe(" M vendor/inner\n");

    expect(await quietGit(outer, ["status", "--porcelain"])).toBe("");
    expect(await quietGit(outer, ["-c", "core.quotePath=false", "status", "--porcelain"])).toBe("");
    expect(await quietGit(outer, ["diff"])).toBe("");
    expect(await quietGit(outer, ["diff", "--name-only", "HEAD"])).toBe("");
  });

  it("still tells when that repo has another commit checked out", async () => {
    const { outer, inner } = await nested();
    await plainGit(inner, "commit", "-q", "-am", "two");

    expect(await quietGit(outer, ["status", "--porcelain"])).toBe(" M vendor/inner\n");
    expect(await quietGit(outer, ["diff", "--name-only"])).toBe("vendor/inner\n");
  });

  it("gets only what git needs of the factory's environment, and GitHub's token only to reach a remote", async () => {
    const { outer } = await nested();
    vi.stubEnv("SOME_FACTORY_SECRET", "s3cret");
    vi.stubEnv("GH_TOKEN", "t0ken");
    const names = async (...args: string[]) => (await quietGit(outer, ["-c", "alias.names=!env #", ...args])).split("\n").map((line) => line.split("=")[0]);

    const local = await names("names");
    expect(local).toEqual(expect.arrayContaining(["PATH", "HOME", "GIT_TERMINAL_PROMPT"]));
    expect(local).not.toContain("SOME_FACTORY_SECRET");
    expect(local).not.toContain("GH_TOKEN");

    // The alias ignores what follows it: naming the command is enough.
    const remote = await names("names", "fetch");
    expect(remote).toContain("GH_TOKEN");
    expect(remote).not.toContain("SOME_FACTORY_SECRET");
  });
});
