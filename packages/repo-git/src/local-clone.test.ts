import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, GitLocalRepos } from "./index.ts";

// Real git in temp folders: the owner's root (`code`) holds their repos, and
// the factory keeps its clones in its own repos folder beside it.

const IDENTITY = ["-c", "user.name=Owner", "-c", "user.email=owner@example.com"];

let base: string;
let home: string;
let root: string;
let reposDir: string;

async function repoAt(path: string, options: { origin?: string; branch?: string } = {}): Promise<string> {
  await mkdir(path, { recursive: true });
  await git(path, ["init", "--quiet", `--initial-branch=${options.branch ?? "main"}`]);
  if (options.origin) await git(path, ["remote", "add", "origin", options.origin]);
  return path;
}

async function commit(folder: string, files: Readonly<Record<string, string>>, message: string): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(folder, path, ".."), { recursive: true });
    await writeFile(join(folder, path), content);
  }
  await git(folder, ["add", "-A"]);
  await git(folder, [...IDENTITY, "commit", "--quiet", "-m", message]);
  return (await git(folder, ["rev-parse", "HEAD"])).trim();
}

/** What the clone has on its default branch (origin's HEAD), at `path`. */
async function onDefaultBranch(clone: string, path: string): Promise<string | undefined> {
  try {
    return await git(clone, ["show", `refs/remotes/origin/HEAD:${path}`]);
  } catch {
    return undefined;
  }
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "sf-local-clone-"));
  home = join(base, "home");
  root = join(home, "code");
  reposDir = join(base, "repos");
  await repoAt(join(home, ".ssh"));
  await mkdir(root, { recursive: true });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function localRepos(options: { root?: string | undefined; reposDir?: string } = {}): GitLocalRepos {
  return new GitLocalRepos({ root: "root" in options ? options.root : root, home, reposDir: options.reposDir ?? reposDir });
}

describe("GitLocalRepos.resolveName", () => {
  it("maps a local/… name back to its folder under the root, nested folders too", async () => {
    await repoAt(join(root, "clients", "acme"));

    expect(await localRepos().resolveName("local/clients/acme")).toMatchObject({
      ok: true,
      kind: "local",
      targetRepo: "local/clients/acme",
    });
  });

  it("refuses a name that climbs out of the root", async () => {
    expect(await localRepos().resolveName("local/../.ssh")).toEqual({ ok: false, error: expect.stringMatching(/escapes/) });
  });

  it("refuses a name with no repo behind it, and one that isn't a Local repo's name", async () => {
    expect(await localRepos().resolveName("local/nowhere")).toEqual({ ok: false, error: expect.stringMatching(/no folder/) });
    expect(await localRepos().resolveName("kobikis/turncall")).toEqual({ ok: false, error: expect.stringMatching(/local\//) });
  });

  it("refuses every name, naming the setting, while no root is set", async () => {
    expect(await localRepos({ root: undefined }).resolveName("local/notes")).toEqual({
      ok: false,
      error: expect.stringContaining("FACTORY_LOCAL_REPOS_ROOT"),
    });
  });
});

describe("the factory's clone of a Local repo", () => {
  it("is made from the folder on the first refresh, under the repos folder at local/<path>", async () => {
    const folder = await repoAt(join(root, "notes"));
    await commit(folder, { "README.md": "# Notes\n" }, "Initial commit");

    await localRepos().refresh("local/notes");

    const clone = join(reposDir, "local", "notes");
    expect(await onDefaultBranch(clone, "README.md")).toBe("# Notes\n");
    expect(await localRepos().clone("local/notes")).toBe(clone);
  });

  it("sees only committed work on the default branch: never uncommitted changes or other branches", async () => {
    const folder = await repoAt(join(root, "notes"));
    await commit(folder, { "README.md": "# Notes\n" }, "Initial commit");
    await git(folder, ["switch", "--quiet", "-c", "experiment"]);
    await commit(folder, { "experiment.txt": "wip\n" }, "Try something");
    await writeFile(join(folder, "README.md"), "# Notes, edited but not committed\n");

    await localRepos().refresh("local/notes");

    const clone = join(reposDir, "local", "notes");
    expect(await onDefaultBranch(clone, "README.md")).toBe("# Notes\n");
    expect(await onDefaultBranch(clone, "experiment.txt")).toBeUndefined();
  });

  it("is brought up to the folder's latest commit on each refresh", async () => {
    const folder = await repoAt(join(root, "notes"));
    await commit(folder, { "README.md": "# Notes\n" }, "Initial commit");
    await localRepos().refresh("local/notes");

    await commit(folder, { "README.md": "# Notes v2\n" }, "Second commit");
    await localRepos().refresh("local/notes");

    expect(await onDefaultBranch(join(reposDir, "local", "notes"), "README.md")).toBe("# Notes v2\n");
  });

  it("follows a master default branch when the folder has no main", async () => {
    const folder = await repoAt(join(root, "old"), { branch: "master" });
    await commit(folder, { "README.md": "# Old\n" }, "Initial commit");

    await localRepos().refresh("local/old");

    expect(await onDefaultBranch(join(reposDir, "local", "old"), "README.md")).toBe("# Old\n");
  });

  it("never touches the owner's folder: its branch, index and working tree stay as they were", async () => {
    const folder = await repoAt(join(root, "notes"));
    await commit(folder, { "README.md": "# Notes\n" }, "Initial commit");
    await git(folder, ["switch", "--quiet", "-c", "feature"]);
    await writeFile(join(folder, "README.md"), "# Edited\n");
    await writeFile(join(folder, "staged.txt"), "staged\n");
    await git(folder, ["add", "staged.txt"]);
    const before = await git(folder, ["status", "--porcelain=v2", "--branch"]);

    await localRepos().refresh("local/notes");
    await localRepos().refresh("local/notes");

    expect(await git(folder, ["status", "--porcelain=v2", "--branch"])).toBe(before);
    expect(await readFile(join(folder, "README.md"), "utf8")).toBe("# Edited\n");
    expect((await git(folder, ["branch", "--format=%(refname:short)"])).split("\n").filter(Boolean).sort()).toEqual(["feature", "main"]);
  });

  it("refuses to refresh a folder that has no commits yet, saying so", async () => {
    await repoAt(join(root, "empty"));

    await expect(localRepos().refresh("local/empty")).rejects.toThrow(/no commits/);
  });

  it("refuses to refresh a name whose folder is gone", async () => {
    await expect(localRepos().refresh("local/gone")).rejects.toThrow(/no folder/);
  });

  it("clones on first use when asked for the clone's folder", async () => {
    const folder = await repoAt(join(root, "notes"));
    await commit(folder, { "README.md": "# Notes\n" }, "Initial commit");

    const clone = await localRepos().clone("local/notes");

    expect(await onDefaultBranch(clone, "README.md")).toBe("# Notes\n");
  });

  it("makes no clone without a repos folder (canned agents work in memory), but still checks the folder", async () => {
    const folder = await repoAt(join(root, "notes"));
    await commit(folder, { "README.md": "# Notes\n" }, "Initial commit");
    const canned = new GitLocalRepos({ root, home });

    await canned.refresh("local/notes");
    await expect(canned.refresh("local/gone")).rejects.toThrow(/no folder/);
    await expect(canned.clone("local/notes")).rejects.toThrow(/FACTORY_REPOS_DIR|repos folder/);
  });
});
