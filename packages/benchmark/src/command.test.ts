import { access, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { TestRunRequest } from "@software-factory/foreman";
import { FakeSandboxImages, InMemoryBrainStore } from "@software-factory/foreman/fakes";
import { afterAll, describe, expect, it, vi } from "vitest";
import { checkedTasks } from "./checked-tasks.ts";
import { benchmarkCommand } from "./command.ts";
import { taskCopies } from "./task-copy.ts";
import { ADDED_FILES, EXAMPLE_FILES, exampleRepo, fakeGitHub, git, HIDDEN_TEST, HostRunner, removeTempFolders, taskPage, tempFolder, type ExampleRepo } from "./testing.ts";

// Plenty of git, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000 });
afterAll(removeTempFolders);

/** A Benchmark on fakes: a made-up repo on this disk, an in-memory Brain, no Docker, and test runs that run on this machine. */
async function setup(pages: (repo: ExampleRepo) => Readonly<Record<string, string>>, change?: Readonly<Record<string, string>>) {
  const root = await tempFolder();
  const repo = await exampleRepo(join(root, "origin"), change);
  const dataDir = join(root, "benchmark");
  const copies = taskCopies({ dataDir, host: fakeGitHub({ "acme/example-app": repo.folder }), home: root });
  const runner = new HostRunner((targetRepo) => copies.localRepos.clone(targetRepo));
  const images = new FakeSandboxImages();
  const brain = new InMemoryBrainStore();
  const tasks = Object.entries(pages(repo)).map(([id, content]) => ({ path: `benchmark/tasks/${id}.md`, content }));
  if (tasks.length > 0) await brain.commit({ message: "Tasks", pages: tasks });
  let opened = 0;
  let closed = 0;
  async function benchmark(...args: string[]): Promise<{ code: number; printed: string }> {
    const lines: string[] = [];
    const code = await benchmarkCommand(args, {
      print: (text) => void lines.push(text),
      terminal: { isTTY: true, ask: () => Promise.reject(new Error("A check asks nothing")) },
      open: async () => {
        opened += 1;
        return { brain, copies, runner, images, checked: checkedTasks(dataDir), close: async () => void (closed += 1) };
      },
      openToRun: () => Promise.reject(new Error("A check opens nothing that can start an agent")),
    });
    return { code, printed: lines.join("\n") };
  }
  return { root, repo, dataDir, copies, runner, images, brain, benchmark, opens: () => [opened, closed] };
}

const onRealChange = (request: TestRunRequest) => request.targetRepo.includes("real-change");
const isHidden = (request: TestRunRequest) => request.test.command === HIDDEN_TEST.command;

describe.concurrent("benchmark check", () => {
  it("says a task is ready when its hidden tests fail on the starting commit and pass on the real change, and the repo's tests pass on both", async () => {
    const { benchmark, runner, dataDir, opens } = await setup((repo) => ({ "greet-by-name": taskPage(repo) }));

    const { code, printed } = await benchmark("check");

    expect(code).toBe(0);
    expect(printed).toMatch(/^ready\s+greet-by-name$/m);
    // How they failed, so the owner sees it wasn't for some other reason.
    expect(printed).toContain("no greeting for Ada");
    expect(runner.testRuns.map(({ request }) => [onRealChange(request), request.test.command])).toEqual([
      [false, HIDDEN_TEST.command],
      [false, "sh test.sh"],
      [true, HIDDEN_TEST.command],
      [true, "sh test.sh"],
    ]);
    expect(opens()).toEqual([1, 1]);
    // Nothing of the copies is kept, the real change's above all.
    for (const folder of ["folders", "repos"]) expect((await readdir(join(dataDir, folder), { recursive: true })).filter((path) => path.includes("greet-by-name"))).toEqual([]);
  });

  it("starts no agent, and gives a test run nothing but the branch, the command and the image", async () => {
    const { benchmark, runner } = await setup((repo) => ({ "greet-by-name": taskPage(repo) }));

    await benchmark("check");

    expect([runner.runs, runner.replies, runner.continued]).toEqual([[], [], []]);
    for (const { request } of runner.testRuns) expect(Object.keys(request).sort()).toEqual(["branch", "image", "orderId", "targetRepo", "test", "testBranch"]);
  });

  it("refuses a task whose hidden tests pass on the starting commit", async () => {
    const { benchmark } = await setup((repo) => ({ "greet-by-name": taskPage(repo, { hidden: "sh greet.sh Ada | grep Hello\n" }) }));

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/^refused\s+greet-by-name$/m);
    expect(printed).toMatch(/hidden tests pass on the starting commit/);
  });

  it("refuses a task whose hidden tests fail on the real change, with the end of what they printed", async () => {
    const { benchmark } = await setup((repo) => ({ "greet-by-name": taskPage(repo, { hidden: "sh greet.sh Ada | grep 'Good evening' || { echo expected an evening greeting; exit 1; }\n" }) }));

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/^refused\s/m);
    expect(printed).toMatch(/hidden tests fail on the real change/);
    expect(printed).toContain("expected an evening greeting");
  });

  it("refuses a task when the Run Recipe's Test command fails on the starting commit", async () => {
    const recipe = ADDED_FILES["docs/agents/run-recipe.md"].replace("sh test.sh", "sh greet.sh Ada | grep Ada || { echo broken before; exit 1; }");
    const { benchmark } = await setup((repo) => ({ "greet-by-name": taskPage(repo, { added: { ...ADDED_FILES, "docs/agents/run-recipe.md": recipe } }) }));

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/Test command fails on the starting commit/);
    expect(printed).toContain("broken before");
    expect(printed).not.toMatch(/fails on the real change/);
  });

  it("refuses a task when the Run Recipe's Test command fails on the real change", async () => {
    const { benchmark } = await setup((repo) => ({ "greet-by-name": taskPage(repo) }), { "greet.sh": "echo Hello $1\n", "test.sh": "echo broken after; exit 1\n" });

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/Test command fails on the real change/);
    expect(printed).toContain("broken after");
    expect(printed).not.toMatch(/fails on the starting commit/);
  });

  it("gives every reason a task is refused for", async () => {
    const { benchmark } = await setup((repo) => ({ "greet-by-name": taskPage(repo, { hidden: "true\n" }) }), { ...EXAMPLE_FILES, "test.sh": "exit 1\n" });

    const { printed } = await benchmark("check");

    expect(printed).toMatch(/hidden tests pass on the starting commit/);
    expect(printed).toMatch(/Test command fails on the real change/);
  });

  it("doesn't refuse a task whose sandbox failed to start: it says so, and that the task wasn't checked", async () => {
    const { benchmark, runner } = await setup((repo) => ({ "greet-by-name": taskPage(repo) }));
    runner.testResult = (request) => (onRealChange(request) && isHidden(request) ? { outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true } : undefined);

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/^not checked\s+greet-by-name$/m);
    expect(printed).toMatch(/sandbox failed to start.*Cannot connect to the Docker daemon\./);
    expect(printed).not.toMatch(/refused|hidden tests fail/);
  });

  it("doesn't take tests that couldn't run on the starting commit for failing ones", async () => {
    const { benchmark, runner } = await setup((repo) => ({ "greet-by-name": taskPage(repo) }));
    runner.testResult = (request) => (!onRealChange(request) && isHidden(request) ? { outcome: "failed", error: "The sandbox gateway is down." } : undefined);

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/^not checked\s/m);
    expect(printed).toContain("The sandbox gateway is down.");
  });

  it("doesn't refuse a task when an image didn't build, with the end of the build's log", async () => {
    const dockerfile = "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\nRUN false\n";
    const { benchmark, images, runner } = await setup((repo) => ({ "greet-by-name": taskPage(repo, { added: { ...ADDED_FILES, ".sandcastle/Dockerfile": dockerfile } }) }));
    images.failNextRepo({ log: "E: Unable to locate package pretend" });

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/^not checked\s/m);
    expect(printed).toMatch(/sandbox image/);
    expect(printed).toContain("E: Unable to locate package pretend");
    expect(runner.testRuns).toEqual([]);
  });

  it("runs every test in the starting copy's image, built from the task's Dockerfile and Warm step", async () => {
    const dockerfile = "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n";
    const recipe = `${ADDED_FILES["docs/agents/run-recipe.md"]}\n## Warm\n\n\`\`\`sh\ncat warm-inputs/greet.sh\n\`\`\`\n\n## Warm inputs\n\n- \`greet.sh\`\n`;
    const { benchmark, images, runner } = await setup((repo) => ({ "greet-by-name": taskPage(repo, { added: { ...ADDED_FILES, "docs/agents/run-recipe.md": recipe, ".sandcastle/Dockerfile": dockerfile } }) }));

    expect((await benchmark("check")).code).toBe(0);

    expect(images.repoBuilds).toMatchObject([{ targetRepo: "local/greet-by-name", dockerfile, warm: { script: "cat warm-inputs/greet.sh", inputs: [{ path: "greet.sh", content: "echo Hello\n" }] } }]);
    expect(new Set(runner.testRuns.map(({ request }) => request.image))).toEqual(new Set([images.repoBuilds[0]!.image]));
  });

  it.each([
    ["an Onboarding file", { "docs/agents/run-recipe.md": ADDED_FILES["docs/agents/run-recipe.md"], "docs/agents/agent-map.md": "x\n" }, /docs\/agents\/issue-tracker\.md/],
    ["the Run Recipe", { "docs/agents/issue-tracker.md": "x\n", "docs/agents/agent-map.md": "x\n" }, /docs\/agents\/run-recipe\.md/],
    ["the Test section", { ...ADDED_FILES, "docs/agents/run-recipe.md": "## Boot\n\nx\n\n## Health check\n\nx\n" }, /Run Recipe.*Test/],
    ["the Boot section", { ...ADDED_FILES, "docs/agents/run-recipe.md": "## Health check\n\nx\n\n## Test\n\n`sh test.sh`\n" }, /Run Recipe.*Boot.*Health check/],
    ["a short-form Dockerfile", { ...ADDED_FILES, ".sandcastle/Dockerfile": "FROM node:26\n" }, /\.sandcastle\/Dockerfile.*short form/],
    ["a sandbox of its own", { ...ADDED_FILES, "docs/agents/run-recipe.md": `${ADDED_FILES["docs/agents/run-recipe.md"]}\n## Companions\n\n- acme/api port 8000\n` }, /Run Recipe.*Companion.*acme\/api/],
  ])("refuses a task without %s, before any image or test run", async (_what, added, message) => {
    const { benchmark, images, runner } = await setup((repo) => ({ "greet-by-name": taskPage(repo, { added: added as Record<string, string> }) }));

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed).toMatch(/^refused\s/m);
    expect(printed).toMatch(message);
    expect([images.ensured, runner.testRuns.length]).toEqual([0, 0]);
  });

  it("refuses a task with a field missing, naming it, and one whose commit isn't in the repo, and still checks the others", async () => {
    const { benchmark, runner } = await setup((repo) => ({
      "a-no-repo": taskPage(repo).replace(/^- Target Repo.*$/m, ""),
      "b-wrong-commit": taskPage({ ...repo, startingCommit: "d".repeat(40) }),
      "c-good": taskPage(repo),
    }));

    const { code, printed } = await benchmark("check");

    expect(code).toBe(1);
    expect(printed.split("\n").filter((line) => /^\S/.test(line))).toEqual([expect.stringMatching(/^refused\s+a-no-repo$/), expect.stringMatching(/^refused\s+b-wrong-commit$/), expect.stringMatching(/^ready\s+c-good$/), "1 ready, 2 refused."]);
    expect(printed).toMatch(/Target Repo is missing/);
    expect(printed).toMatch(/Starting commit d{40} isn't in acme\/example-app/);
    expect(new Set(runner.testRuns.map(({ request }) => request.orderId))).toEqual(new Set(["benchmark-c-good"]));
  });

  it("checks only the tasks it is given, and says which name no task", async () => {
    const { benchmark, runner } = await setup((repo) => ({ one: taskPage(repo), two: taskPage(repo) }));

    const only = await benchmark("check", "two", "two");
    expect(only.printed).toMatch(/^ready\s+two$/m);
    expect(only.printed).not.toContain("one");
    expect(runner.testRuns).toHaveLength(4);

    const unknown = await benchmark("check", "three", "two");
    expect(unknown.code).toBe(1);
    expect(unknown.printed).toMatch(/no task called three.*one, two/i);
    expect(runner.testRuns).toHaveLength(4);
  });

  it("says when the Brain has no tasks, and where they go", async () => {
    const { benchmark } = await setup(() => ({}));

    expect(await benchmark("check")).toEqual({ code: 1, printed: expect.stringContaining("benchmark/tasks/") });
  });

  it("leaves the Target Repo as it was", async () => {
    const { benchmark, repo } = await setup((repo) => ({ "greet-by-name": taskPage(repo) }));
    const state = async () => [await git(repo.folder, "for-each-ref"), await git(repo.folder, "status", "--porcelain"), await git(repo.folder, "count-objects", "-v"), await git(repo.folder, "worktree", "list")];
    const before = await state();

    await benchmark("check");

    expect(await state()).toEqual(before);
  });
});

describe.concurrent("the benchmark command", () => {
  it("shows how it is used, and opens nothing, for no command, an unknown one or an unknown option", async () => {
    const { benchmark, opens, dataDir } = await setup(() => ({}));

    for (const args of [[], ["frobnicate"], ["check", "--all"], ["check", "--side", "baseline"], ["check", "--pretend"], ["run", "--yes"]]) {
      expect(await benchmark(...args)).toEqual({ code: 2, printed: expect.stringContaining("check [task") });
    }
    expect(await benchmark("--help")).toEqual({ code: 0, printed: expect.stringContaining("check [task") });
    expect(opens()).toEqual([0, 0]);
    await expect(access(dataDir)).rejects.toThrow();
  });
});
