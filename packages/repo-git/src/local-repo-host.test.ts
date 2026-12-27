import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ONBOARDING_FILES } from "@software-factory/foreman";
import { git, GitLocalRepos, GitRepo, LocalRepoDocs, LocalRepoHost } from "./index.ts";

// Real git in temp folders: the owner's Local repo `local/notes` under the
// root, with its onboarding files, glossary and ADRs committed on main, and
// the factory's clone of it in a repos folder beside it.

const IDENTITY = ["-c", "user.name=Owner", "-c", "user.email=owner@example.com"];
const REPO = "local/notes";

let base: string;
let folder: string;
let localRepos: GitLocalRepos;

async function commitAll(dir: string, files: Readonly<Record<string, string>>, message: string): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  await git(dir, ["add", "-A"]);
  await git(dir, [...IDENTITY, "commit", "--quiet", "-m", message]);
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "sf-local-repo-host-"));
  const root = join(base, "code");
  folder = join(root, "notes");
  await mkdir(folder, { recursive: true });
  await git(folder, ["init", "--quiet", "--initial-branch=main"]);
  await commitAll(
    folder,
    {
      ...Object.fromEntries(Object.values(ONBOARDING_FILES).map((path) => [path, `# ${path}\n`])),
      "GLOSSARY.md": "# Glossary\n\n**Note**: a thing written down.\n",
      "docs/adr/0002-search.md": "# Search\n",
      "docs/adr/0001-storage.md": "# Storage\n",
      "docs/adr/README.txt": "not an ADR\n",
    },
    "Onboard by hand",
  );
  // Uncommitted: the factory never sees it.
  await writeFile(join(folder, "GLOSSARY.md"), "# Glossary, half edited\n");
  localRepos = new GitLocalRepos({ root, home: base, reposDir: join(base, "repos") });
  await localRepos.refresh(REPO);
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

function host(): LocalRepoHost {
  return new LocalRepoHost({ repoDir: (targetRepo) => localRepos.clone(targetRepo), localRepos });
}

describe("LocalRepoHost", () => {
  it("reads files from the default branch of the factory's clone, as committed in the owner's folder", async () => {
    expect(await host().hasFiles(REPO, Object.values(ONBOARDING_FILES))).toBe(true);
    expect(await host().hasFiles(REPO, [ONBOARDING_FILES.runRecipe, "missing.md"])).toBe(false);
    expect(await host().readFile(REPO, "GLOSSARY.md")).toBe("# Glossary\n\n**Note**: a thing written down.\n");
    expect(await host().readFile(REPO, "missing.md")).toBeUndefined();
  });

  it("lists the files at or under each path on the default branch, with blob ids that follow their content", async () => {
    const listed = await host().listFiles(REPO, ["docs/adr", "GLOSSARY.md", "missing", "docs/adr/0001-storage.md"]);

    expect(listed.map((file) => file.path)).toEqual(["GLOSSARY.md", "docs/adr/0001-storage.md", "docs/adr/0002-search.md", "docs/adr/README.txt"]);
    // The committed glossary, not the half-edited one in the folder: git's blob id of its content.
    expect(listed[0]!.blob).toBe((await git(folder, ["rev-parse", "HEAD:GLOSSARY.md"])).trim());
    expect(await host().listFiles(REPO, ["missing"])).toEqual([]);
  });

  it("says a Local repo exists while its folder does, and never offers to create one", async () => {
    expect(await host().repoExists(REPO)).toBe(true);
    expect(await host().repoExists("local/gone")).toBe(false);
    expect(await host().canCreateRepoIn("local")).toBe(false);
    await expect(host().createRepo({ targetRepo: "local/new", description: "New" })).rejects.toThrow(/local repos/);
  });

  it("never merges or updates a Delivered branch itself, and has no Checks of its own yet", async () => {
    await expect(host().mergePullRequest(REPO, "factory/order-x")).rejects.toThrow(/owner merges Delivered branches themselves/);
    await expect(host().updatePullRequestBranch(REPO, "factory/order-x")).rejects.toThrow(/owner merges Delivered branches themselves/);
    expect(await host().checks(REPO, "factory/order-x")).toEqual({ checks: [] });
    expect(await host().postMergeChecks(REPO, "factory/order-x")).toEqual({ checks: [] });
  });
});

describe("LocalRepoHost delivering branches", () => {
  /** Commits `files` on `branch` in the factory's clone, as a Run's work would land there. */
  async function work(branch: string, files: Readonly<Record<string, string>>): Promise<string> {
    const repo = new GitRepo({ repoDir: (targetRepo) => localRepos.clone(targetRepo) });
    return (await repo.commitFiles(REPO, { branch, message: `Work on ${branch}`, files })).sha;
  }

  async function ownerRef(ref: string): Promise<string | undefined> {
    return (await git(folder, ["rev-parse", "--verify", "--quiet", ref]).catch(() => "")).trim() || undefined;
  }

  it("pushes the branch into the owner's folder as factory/…, with its diff and the exact merge command", async () => {
    const sha = await work("factory/order-1/integration", { "src/toggle.ts": "export const toggle = true;\n" });

    const delivered = await host().proposeBranch({
      targetRepo: REPO,
      branch: "factory/order-1/integration",
      title: "Add a toggle",
      body: "B",
      deliverAs: "factory/order-1",
    });

    expect(delivered).toMatchObject({
      number: "factory/order-1",
      delivered: {
        branch: "factory/order-1",
        folder: await realpath(folder),
        defaultBranch: "main",
        mergeCommand: "git merge factory/order-1",
        patchTruncated: false,
      },
    });
    expect(delivered.delivered!.stat).toMatch(/src\/toggle\.ts \| 1 \+/);
    expect(delivered.delivered!.patch).toContain("+export const toggle = true;");
    expect(await ownerRef("refs/heads/factory/order-1")).toBe(sha);
  });

  it("never touches the owner's working tree, index or checked-out branch", async () => {
    await work("factory/order-2/integration", { "GLOSSARY.md": "# Glossary, by the factory\n" });

    await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-2/integration", title: "T", body: "B", deliverAs: "factory/order-2" });

    expect((await git(folder, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/main");
    expect(await readFile(join(folder, "GLOSSARY.md"), "utf8")).toBe("# Glossary, half edited\n");
    expect(await git(folder, ["diff", "--cached", "--name-only"])).toBe("");
  });

  it("pushes again over its earlier delivery, even after the branch was redone from scratch", async () => {
    await work("factory/order-3/devops-1", { "docs/agents/agent-map.md": "first\n" });
    const first = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-3/devops-1", title: "T", body: "B", deliverAs: "factory/order-3" });
    const redone = await work("factory/order-3/devops-2", { "docs/agents/agent-map.md": "second\n" });

    const again = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-3/devops-2", title: "T", body: "B", deliverAs: "factory/order-3" });

    expect(again.number).toBe(first.number);
    expect(await ownerRef("refs/heads/factory/order-3")).toBe(redone);
  });

  it("names the Delivered branch one level under factory/ when the caller names none", async () => {
    await work("factory/order-4/lesson-ab", { "CLAUDE.md": "# Lesson\n" });

    const delivered = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-4/lesson-ab", title: "T", body: "B" });

    expect(delivered.delivered?.branch).toBe("factory/order-4-lesson-ab");
    expect(await ownerRef("refs/heads/factory/order-4-lesson-ab")).toBeDefined();
  });

  it("cuts a long patch short, saying so", async () => {
    await work("factory/order-5/integration", { "big.txt": "a line of text that repeats\n".repeat(5_000) });

    const delivered = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-5/integration", title: "T", body: "B", deliverAs: "factory/order-5" });

    expect(delivered.delivered!.patchTruncated).toBe(true);
    expect(delivered.delivered!.patch.length).toBeLessThanOrEqual(20_000);
    expect(delivered.delivered!.stat).toContain("big.txt");
  });

  it("refuses to push to a branch checked out in the owner's folder, and says so", async () => {
    await work("factory/order-6/integration", { "src/six.ts": "6\n" });
    await git(folder, ["branch", "factory/order-6", "main"]);
    const before = await ownerRef("refs/heads/factory/order-6");
    await git(folder, ["worktree", "add", "--quiet", join(base, "owner-worktree"), "factory/order-6"]);

    await expect(
      host().proposeBranch({ targetRepo: REPO, branch: "factory/order-6/integration", title: "T", body: "B", deliverAs: "factory/order-6" }),
    ).rejects.toThrow(/factory\/order-6 is checked out in .*owner-worktree/);
    expect(await ownerRef("refs/heads/factory/order-6")).toBe(before);
  });

  it("refuses to push to the branch checked out in the owner's own folder", async () => {
    const busy = join(base, "code", "busy");
    await mkdir(busy, { recursive: true });
    await git(busy, ["init", "--quiet", "--initial-branch=main"]);
    await commitAll(busy, { "README.md": "busy\n" }, "Start");
    await localRepos.refresh("local/busy");
    await git(busy, ["checkout", "--quiet", "-b", "factory/onboarding"]);
    const repo = new GitRepo({ repoDir: (targetRepo) => localRepos.clone(targetRepo) });
    await repo.commitFiles("local/busy", { branch: "factory/order-7/devops-1", message: "Onboard", files: { "x.md": "x\n" } });

    await expect(
      host().proposeBranch({ targetRepo: "local/busy", branch: "factory/order-7/devops-1", title: "T", body: "B", deliverAs: "factory/onboarding" }),
    ).rejects.toThrow(/factory\/onboarding is checked out in .*busy/);
  });

  it("refuses a Delivered branch name that isn't one level under factory/", async () => {
    await work("factory/order-8/integration", { "src/eight.ts": "8\n" });

    for (const deliverAs of ["main", "factory/a/b", "factory/..", "factory/-x"]) {
      await expect(
        host().proposeBranch({ targetRepo: REPO, branch: "factory/order-8/integration", title: "T", body: "B", deliverAs }),
      ).rejects.toThrow(/Not a Delivered branch/);
    }
  });

  it("sees a Delivered branch as merged once the owner merges it into their default branch, even after deleting it", async () => {
    await work("factory/order-9/integration", { "src/nine.ts": "9\n" });
    const { number } = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-9/integration", title: "T", body: "B", deliverAs: "factory/order-9" });
    expect(await host().isMerged(REPO, number)).toBe(false);

    await git(folder, [...IDENTITY, "merge", "--quiet", "--no-ff", "--no-edit", "factory/order-9"]);
    expect(await host().isMerged(REPO, number)).toBe(true);

    await git(folder, ["branch", "--quiet", "-d", "factory/order-9"]);
    expect(await host().isMerged(REPO, number)).toBe(true);
  });

  it("has the default branch at the very commit it delivered after the owner's plain merge, so what was proven on it still holds", async () => {
    const sha = await work("factory/order-23/integration", { "src/twenty-three.ts": "23\n" });
    const { delivered } = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-23/integration", title: "T", body: "B", deliverAs: "factory/order-23" });

    await git(folder, [...IDENTITY, "-c", "merge.ff=true", ...delivered!.mergeCommand.split(" ").slice(1)]);

    const repo = new GitRepo({ repoDir: (targetRepo) => localRepos.clone(targetRepo) });
    expect(await repo.defaultBranchTip(REPO)).toBe(sha);
  });

  it("forgets the commit it delivered once the item closes, leaving the merged branch to the owner", async () => {
    await work("factory/order-17/integration", { "src/seventeen.ts": "17\n" });
    const { number } = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-17/integration", title: "T", body: "B", deliverAs: "factory/order-17" });
    await git(folder, [...IDENTITY, "merge", "--quiet", "--no-ff", "--no-edit", "factory/order-17"]);
    const clone = await localRepos.clone(REPO);

    await host().forgetPullRequest(REPO, number);

    expect((await git(clone, ["for-each-ref", "--format=%(refname)", "refs/delivered/factory/order-17"])).trim()).toBe("");
    expect(await ownerRef("refs/heads/factory/order-17")).toBeDefined();
    // Forgetting one already forgotten changes nothing.
    await host().forgetPullRequest(REPO, number);
  });

  it("deletes the Delivered branch from the owner's folder when it is closed", async () => {
    await work("factory/order-10/integration", { "src/ten.ts": "10\n" });
    const { number } = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-10/integration", title: "T", body: "B", deliverAs: "factory/order-10" });

    await host().closePullRequest(REPO, number, "Rejected");

    expect(await ownerRef("refs/heads/factory/order-10")).toBeUndefined();
    expect(await host().isMerged(REPO, number)).toBe(false);
    // Closing one that is already gone changes nothing.
    await host().closePullRequest(REPO, number, "Rejected again");
  });

  it("refuses to delete a Delivered branch the owner has checked out", async () => {
    await work("factory/order-11/integration", { "src/eleven.ts": "11\n" });
    const { number } = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-11/integration", title: "T", body: "B", deliverAs: "factory/order-11" });
    await git(folder, ["worktree", "add", "--quiet", join(base, "owner-worktree-11"), "factory/order-11"]);

    await expect(host().closePullRequest(REPO, number, "Rejected")).rejects.toThrow(/factory\/order-11 is checked out in/);
    expect(await ownerRef("refs/heads/factory/order-11")).toBeDefined();
  });

  /** The owner commits on `branch` without checking it out, as they might from another clone. Returns the new tip. */
  async function ownerCommitsOn(branch: string): Promise<string> {
    const tip = (await git(folder, [...IDENTITY, "commit-tree", "-p", branch, "-m", "The owner's own work", `${branch}^{tree}`])).trim();
    await git(folder, ["update-ref", `refs/heads/${branch}`, tip]);
    return tip;
  }

  it("never overwrites a Delivered branch the owner committed on: delivering again is refused, saying why", async () => {
    await work("factory/order-12/devops-1", { "src/twelve.ts": "12\n" });
    await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-12/devops-1", title: "T", body: "B", deliverAs: "factory/order-12" });
    const owners = await ownerCommitsOn("factory/order-12");
    await work("factory/order-12/devops-2", { "src/twelve.ts": "twelve\n" });

    await expect(
      host().proposeBranch({ targetRepo: REPO, branch: "factory/order-12/devops-2", title: "T", body: "B", deliverAs: "factory/order-12" }),
    ).rejects.toThrow(/factory\/order-12 has moved since the factory delivered it/);
    expect(await ownerRef("refs/heads/factory/order-12")).toBe(owners);
  });

  it("never overwrites a factory/… branch it didn't deliver", async () => {
    await work("factory/order-13/integration", { "src/thirteen.ts": "13\n" });
    await git(folder, ["branch", "factory/order-13", "main"]);
    const owners = await ownerCommitsOn("factory/order-13");

    await expect(
      host().proposeBranch({ targetRepo: REPO, branch: "factory/order-13/integration", title: "T", body: "B", deliverAs: "factory/order-13" }),
    ).rejects.toThrow(/factory\/order-13 has moved since the factory delivered it/);
    expect(await ownerRef("refs/heads/factory/order-13")).toBe(owners);
  });

  it("never deletes a Delivered branch the owner committed on when it is closed, saying why", async () => {
    await work("factory/order-14/integration", { "src/fourteen.ts": "14\n" });
    const { number } = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-14/integration", title: "T", body: "B", deliverAs: "factory/order-14" });
    const owners = await ownerCommitsOn("factory/order-14");

    await expect(host().closePullRequest(REPO, number, "Rejected")).rejects.toThrow(/factory\/order-14 has moved since the factory delivered it/);
    expect(await ownerRef("refs/heads/factory/order-14")).toBe(owners);
  });

  it("refuses a checked-out branch even when the owner's repo would update a checked-out branch on push (updateInstead)", async () => {
    const eager = join(base, "code", "eager");
    await mkdir(eager, { recursive: true });
    await git(eager, ["init", "--quiet", "--initial-branch=main"]);
    await commitAll(eager, { "README.md": "eager\n" }, "Start");
    await git(eager, ["config", "receive.denyCurrentBranch", "updateInstead"]);
    await localRepos.refresh("local/eager");
    await git(eager, ["checkout", "--quiet", "-b", "factory/order-15"]);
    const repo = new GitRepo({ repoDir: (targetRepo) => localRepos.clone(targetRepo) });
    await repo.commitFiles("local/eager", { branch: "factory/order-15/integration", message: "Work", files: { "x.md": "x\n" } });

    await expect(
      host().proposeBranch({ targetRepo: "local/eager", branch: "factory/order-15/integration", title: "T", body: "B", deliverAs: "factory/order-15" }),
    ).rejects.toThrow(/factory\/order-15 is checked out in/);
    expect(await readFile(join(eager, "README.md"), "utf8")).toBe("eager\n");
    await expect(readFile(join(eager, "x.md"), "utf8")).rejects.toThrow();
  });

  it("never runs the owner's git hooks when it delivers or deletes a branch", async () => {
    const hooks = join(folder, ".git", "hooks");
    const ran = join(base, "hooks-ran");
    for (const hook of ["reference-transaction", "pre-receive", "update", "post-receive", "post-update", "post-checkout"]) {
      await writeFile(join(hooks, hook), `#!/bin/sh\necho ${hook} >> "${ran}"\n`, { mode: 0o755 });
    }
    try {
      await work("factory/order-16/integration", { "src/sixteen.ts": "16\n" });
      const { number } = await host().proposeBranch({ targetRepo: REPO, branch: "factory/order-16/integration", title: "T", body: "B", deliverAs: "factory/order-16" });
      await host().closePullRequest(REPO, number, "Rejected");

      await expect(readFile(ran, "utf8")).rejects.toThrow();
      expect(await ownerRef("refs/heads/factory/order-16")).toBeUndefined();
    } finally {
      for (const hook of ["reference-transaction", "pre-receive", "update", "post-receive", "post-update", "post-checkout"]) await rm(join(hooks, hook));
    }
  });
});

describe("LocalRepoHost when the folder changes under it", () => {
  /** A Local repo `local/<name>` with one commit, its clone made, and work on a branch ready to deliver. */
  async function localRepo(name: string): Promise<{ dir: string; targetRepo: string; deliver: () => Promise<unknown> }> {
    const dir = join(base, "code", name);
    await mkdir(dir, { recursive: true });
    await git(dir, ["init", "--quiet", "--initial-branch=main"]);
    await commitAll(dir, { "README.md": `${name}\n` }, "Start");
    const targetRepo = `local/${name}`;
    await localRepos.refresh(targetRepo);
    const repo = new GitRepo({ repoDir: (candidate) => localRepos.clone(candidate) });
    await repo.commitFiles(targetRepo, { branch: "factory/order-20/integration", message: "Work", files: { "x.md": "x\n" } });
    const deliver = () =>
      host().proposeBranch({ targetRepo, branch: "factory/order-20/integration", title: "T", body: "B", deliverAs: "factory/order-20" });
    return { dir, targetRepo, deliver };
  }

  /** Every operation of the host on `targetRepo`, each expected to refuse with `reason`. */
  async function refusesEverything(targetRepo: string, deliver: () => Promise<unknown>, reason: RegExp): Promise<void> {
    await expect(deliver()).rejects.toThrow(reason);
    await expect(host().hasFiles(targetRepo, ["README.md"])).rejects.toThrow(reason);
    await expect(host().readFile(targetRepo, "README.md")).rejects.toThrow(reason);
    await expect(host().isMerged(targetRepo, "factory/order-20")).rejects.toThrow(reason);
    await expect(host().closePullRequest(targetRepo, "factory/order-20", "Rejected")).rejects.toThrow(reason);
    expect(await host().repoExists(targetRepo)).toBe(false);
    await expect(new LocalRepoDocs({ repoDir: (candidate) => localRepos.clone(candidate), localRepos }).read(targetRepo)).rejects.toThrow(reason);
  }

  it("refuses every operation once the folder has a GitHub origin", async () => {
    const { dir, targetRepo, deliver } = await localRepo("went-public");
    await git(dir, ["remote", "add", "origin", "git@github.com:owner/went-public.git"]);

    await refusesEverything(targetRepo, deliver, /now has a GitHub origin \(owner\/went-public\)/);
  });

  it("refuses every operation once the folder is gone", async () => {
    const { dir, targetRepo, deliver } = await localRepo("gone-away");
    await rm(dir, { recursive: true, force: true });

    await refusesEverything(targetRepo, deliver, /There's no folder/);
  });

  it("refuses every operation once the folder is a link to another Local repo", async () => {
    const { dir, targetRepo, deliver } = await localRepo("swapped");
    const other = await localRepo("other");
    await rm(dir, { recursive: true, force: true });
    await symlink(other.dir, dir);

    await refusesEverything(targetRepo, deliver, /now resolves to local\/other/);
    expect(await ownerBranches(other.dir)).toEqual(["main"]);
  });
});

async function ownerBranches(dir: string): Promise<string[]> {
  return (await git(dir, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).trim().split("\n");
}

describe("LocalRepoDocs", () => {
  it("reads the glossary and the ADRs from the default branch, ADRs in order, linking to the owner's folder", async () => {
    const docs = await new LocalRepoDocs({ repoDir: (targetRepo) => localRepos.clone(targetRepo), localRepos }).read(REPO);

    expect(docs.map((doc) => doc.path)).toEqual(["GLOSSARY.md", "docs/adr/0001-storage.md", "docs/adr/0002-search.md"]);
    expect(docs[0]!.content).toBe("# Glossary\n\n**Note**: a thing written down.\n");
    expect(docs[1]).toMatchObject({ content: "# Storage\n", url: expect.stringMatching(/^file:\/\/.*\/notes\/docs\/adr\/0001-storage\.md$/) });
  });
});
