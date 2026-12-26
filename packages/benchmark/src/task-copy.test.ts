import { access, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { taskCopies, TaskProblem } from "./task-copy.ts";
import { readTask, type BenchmarkTask } from "./task.ts";
import { ADDED_FILES, commit, exampleRepo, fakeGitHub, git, taskPage, tempFolder, removeTempFolders, type ExampleRepo } from "./testing.ts";

// Plenty of git, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000 });
afterAll(removeTempFolders);

function taskOf(page: string): BenchmarkTask {
  const read = readTask("greet-by-name", page);
  if (!read.ok) throw new Error(read.problems.join("\n"));
  return read.task;
}

async function setup(options: { page?: (repo: ExampleRepo) => string; localReposRoot?: boolean } = {}) {
  const root = await tempFolder();
  const repo = await exampleRepo(join(root, "origin"));
  const github = fakeGitHub({ "acme/example-app": repo.folder });
  const dataDir = join(root, "benchmark");
  const copies = taskCopies({ dataDir, host: github, home: root, localReposRoot: join(root, "origin") });
  return { root, repo, github, dataDir, copies, task: taskOf((options.page ?? taskPage)(repo)) };
}

/** Every commit in a repo's object store, whether or not a ref reaches it. */
async function commitsIn(dir: string): Promise<string[]> {
  const objects = await git(dir, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)");
  return objects.split("\n").flatMap((line) => (line.startsWith("commit ") ? [line.slice("commit ".length)] : []));
}

const exists = (path: string) => access(path).then(() => true, () => false);

describe.concurrent("the copy of a repo a side gets", () => {
  it("is a Local repo with the starting commit's history and one commit adding the task's files", async () => {
    const { copies, task, repo } = await setup();

    const copy = await copies.make(task, "starting commit");

    expect(copy.targetRepo).toBe("local/greet-by-name");
    expect(await copies.localRepos.resolveName(copy.targetRepo)).toEqual({ ok: true, kind: "local", targetRepo: copy.targetRepo, folder: copy.folder });
    for (const dir of [copy.folder, copy.clone]) {
      expect((await git(dir, "log", "--format=%s", "main")).split("\n")).toEqual(["Add the agent docs and the sandbox setup", "Say hello", "Start"]);
      expect(await git(dir, "rev-parse", "main~1")).toBe(repo.startingCommit);
      expect((await git(dir, "diff", "--name-only", "main~1", "main")).split("\n")).toEqual(Object.keys(ADDED_FILES).sort());
      expect(await git(dir, "status", "--porcelain")).toBe("");
    }
    expect(copy.commit).toBe(await git(copy.folder, "rev-parse", "main"));
    expect(await copies.repoHost.readFile(copy.targetRepo, "docs/agents/run-recipe.md")).toBe(ADDED_FILES["docs/agents/run-recipe.md"]);
  });

  it("has nothing of the real change, or of anything after the starting commit, in its git objects, and no GitHub remote", async () => {
    const { copies, task, repo, dataDir } = await setup();

    const copy = await copies.make(task, "starting commit");

    for (const dir of [copy.folder, copy.clone]) {
      expect((await commitsIn(dir)).sort()).toEqual((await git(dir, "rev-list", "main")).split("\n").sort());
      await expect(git(dir, "cat-file", "-e", repo.realChange)).rejects.toThrow();
      expect(await exists(join(dir, ".git", "objects", "info", "alternates"))).toBe(false);
      expect(await exists(join(dir, ".git", "FETCH_HEAD"))).toBe(false);
      expect(await git(dir, "remote", "-v")).not.toMatch(/github|sources|origin\/example-app/);
      // Nothing in its git folder says where the finished change is.
      const texts = await Promise.all((await readdir(join(dir, ".git"), { recursive: true })).map((path) => readFile(join(dir, ".git", path), "utf8").catch(() => "")));
      expect(texts.join("\n")).not.toContain(join(dataDir, "sources"));
      expect(texts.join("\n")).not.toContain(repo.realChange);
    }
    expect(await git(copy.folder, "remote")).toBe("");
  });

  it("is the same commit each time, and starts afresh, whatever an earlier side left", async () => {
    const { copies, task } = await setup();
    const first = await copies.make(task, "starting commit");
    await commit(first.clone, "A side's work", { "greet.sh": "echo Hi\n" });
    await git(first.clone, "branch", "factory/left-over");

    const second = await copies.make(task, "starting commit");

    expect(second).toEqual(first);
    expect(await git(second.clone, "rev-parse", "main")).toBe(first.commit);
    expect(await git(second.clone, "branch", "--list", "--all", "--format=%(refname:short)")).not.toContain("left-over");
  });

  it("replaces a file the commit already has, keeping it executable, and adds no commit when nothing is new", async () => {
    const { copies, repo } = await setup();
    await git(repo.folder, "update-index", "--chmod=+x", "test.sh");
    await git(repo.folder, "commit", "--quiet", "-m", "Make the test executable");
    const startingCommit = await git(repo.folder, "rev-parse", "HEAD");
    const realChange = await commit(repo.folder, "Greet better", { "greet.sh": "echo Hi $1\n" });
    const added = (text: string) => taskOf(taskPage({ startingCommit, realChange }, { added: { "test.sh": text } }));

    const changed = await copies.make(added("true\n"), "starting commit");
    expect(await git(changed.folder, "ls-tree", "main", "test.sh")).toMatch(/^100755 /);
    expect(await git(changed.folder, "show", "main:test.sh")).toBe("true");

    const same = await copies.make(added("sh greet.sh | grep -q Hello\n"), "starting commit");
    expect(same.commit).toBe(startingCommit);
  });

  it("clones the repo from GitHub once, into the Benchmark's own folder, and fetches a commit that came later", async () => {
    const { copies, task, repo, github } = await setup();
    await copies.make(task, "starting commit");
    const next = await commit(repo.folder, "Newer", { "n.md": "n\n" });
    const newest = await commit(repo.folder, "Newest", { "n.md": "nn\n" });

    await copies.make(taskOf(taskPage({ startingCommit: next, realChange: newest })), "starting commit");

    expect(github.clones).toEqual(["acme/example-app"]);
  });

  it("of a Local repo is made without writing to the owner's folder", async () => {
    const { copies, repo } = await setup();
    await writeFile(join(repo.folder, "greet.sh"), "echo work in progress\n");
    const state = async () => {
      const paths = (await readdir(repo.folder, { recursive: true })).sort();
      return Promise.all(paths.map(async (path) => { const info = await stat(join(repo.folder, path)); return info.isFile() ? [path, info.mtimeMs, await readFile(join(repo.folder, path), "base64")] : [path, info.mtimeMs]; }));
    };
    const before = await state();

    const copy = await copies.make(taskOf(taskPage(repo, { targetRepo: "local/example-app" })), "starting commit");
    await copies.make(taskOf(taskPage(repo, { targetRepo: "local/example-app" })), "real change");

    expect(await state()).toEqual(before);
    expect(await git(copy.folder, "rev-parse", "main~1")).toBe(repo.startingCommit);
  });
});

describe.concurrent("the copy of the real change, for checking a task", () => {
  it("holds the real change with the same files added, apart from the copy a side gets", async () => {
    const { copies, task, repo } = await setup();
    const start = await copies.make(task, "starting commit");

    const real = await copies.make(task, "real change");

    expect(await git(real.folder, "rev-parse", "main~1")).toBe(repo.realChange);
    expect(real.targetRepo).not.toBe(start.targetRepo);
    await expect(git(start.clone, "cat-file", "-e", repo.realChange)).rejects.toThrow();
    await copies.remove(real);
    expect([await exists(real.folder), await exists(real.clone), await exists(start.clone)]).toEqual([false, false, true]);
  });
});

describe.concurrent("a task whose commits don't fit", () => {
  it("is refused when a commit isn't in the repo, naming which", async () => {
    const { copies, repo } = await setup();
    const missing = "c".repeat(40);

    const start = copies.make(taskOf(taskPage({ ...repo, startingCommit: missing })), "starting commit");
    await expect(start).rejects.toThrow(TaskProblem);
    await expect(start).rejects.toThrow(/^Starting commit cccccc.* isn't in acme\/example-app/);
    await expect(copies.make(taskOf(taskPage({ ...repo, realChange: missing })), "starting commit")).rejects.toThrow(/^Real change cccccc/);
  });

  it("is refused when the real change doesn't build on the starting commit", async () => {
    const { copies, repo } = await setup();

    const backwards = copies.make(taskOf(taskPage({ startingCommit: repo.realChange, realChange: repo.startingCommit })), "starting commit");

    await expect(backwards).rejects.toThrow(TaskProblem);
    await expect(backwards).rejects.toThrow(/Real change .* doesn't build on the starting commit/);
  });

  it("isn't the task's fault when the repo can't be cloned", async () => {
    const { copies, repo } = await setup();

    const made = copies.make(taskOf(taskPage(repo, { targetRepo: "acme/unreachable" })), "starting commit");

    await expect(made).rejects.toThrow(/Could not resolve/);
    await expect(made).rejects.not.toBeInstanceOf(TaskProblem);
  });
});
