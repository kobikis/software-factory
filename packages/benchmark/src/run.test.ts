import { chmod, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DEFAULT_SETTINGS, type RunRequest } from "@software-factory/foreman";
import { CannedSupervisor, FakeSandboxImages, InMemoryBrainStore, InMemoryEvidenceStore } from "@software-factory/foreman/fakes";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PretendWork } from "./host-runner.ts";
import { cannedOrderRunner } from "./host-runner.ts";
import { checkedTasks } from "./checked-tasks.ts";
import { benchmarkCommand, type RunnableBenchmark } from "./command.ts";
import { openPretendBenchmark } from "./pretend.ts";
import { countedUsd, type BenchmarkRunRecord } from "./results.ts";
import { baseline } from "./sides/baseline.ts";
import { factory } from "./sides/factory.ts";
import type { SideRequest } from "./sides/side.ts";
import { taskCopies } from "./task-copy.ts";
import { ownersTerminal } from "./terminal.ts";
import { ADDED_FILES, exampleRepo, fakeGitHub, git, HIDDEN_TEST, HostRunner, removeTempFolders, taskPage, tempFolder } from "./testing.ts";

// Plenty of git, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000 });
afterAll(removeTempFolders);

const SOLVES = { "greet.sh": "echo Hello $1\n" };
const RESULTS = "benchmark/results/2026-01-31-0915";

interface Options {
  /** What the Baseline's agent does, by task. Default: it solves it for $1.25. */
  work?: (request: RunRequest) => PretendWork;
  tasks?: readonly string[];
  answer?: string;
  isTTY?: boolean;
  changes?: (benchmark: RunnableBenchmark) => Partial<RunnableBenchmark>;
}

/** A Benchmark that can run, on fakes: a made-up repo on this disk, an in-memory Brain, no Docker, and test runs that run on this machine. */
async function setup({ work = () => ({ files: SOLVES, costUsd: 1.25 }), tasks = ["one"], answer = "yes", isTTY = true, changes = () => ({}) }: Options = {}) {
  const root = await tempFolder();
  const repo = await exampleRepo(join(root, "origin"));
  const dataDir = join(root, "benchmark");
  const copies = taskCopies({ dataDir, host: fakeGitHub({ "acme/example-app": repo.folder }), home: root });
  const runner = new HostRunner((targetRepo) => copies.localRepos.clone(targetRepo));
  const images = new FakeSandboxImages();
  const brain = new InMemoryBrainStore();
  const pages = tasks.map((id) => ({ path: `benchmark/tasks/${id}.md`, content: taskPage(repo) }));
  if (pages.length > 0) await brain.commit({ message: "Tasks", pages });
  const checked = checkedTasks(dataDir);
  for (const id of tasks) await checked.record(id, taskPage(repo), true);
  const said: string[] = [];
  const opened: string[] = [];
  /** What the owner types when asked, now and in later commands. */
  const replies = { next: answer };
  let clock = Date.parse("2026-01-31T09:15:00Z");
  runner.sessionWork = async (request) => {
    // A session of 4 minutes and 10 seconds, that nothing else adds to.
    clock += 250_000;
    said.push("spending");
    return work(request);
  };
  const benchmark: RunnableBenchmark = {
    brain,
    copies,
    runner,
    images,
    checked,
    dataDir,
    sides: [baseline({ runner, model: "claude-sonnet-5-5" })],
    claude: { ok: true, what: "the API key in the env file" },
    allowSpending: () => void said.push("allowed"),
    factoryCommit: "f".repeat(40),
    now: () => new Date(clock),
    sleep: async (ms) => void said.push(`slept ${ms}`),
    close: async () => void opened.push("closed"),
  };
  Object.assign(benchmark, changes(benchmark));
  const run = async (...args: string[]) => {
    const lines: string[] = [];
    const code = await benchmarkCommand(["run", ...args], {
      print: (text) => void lines.push(text),
      terminal: {
        isTTY,
        async ask(question) {
          said.push("asked");
          lines.push(question);
          return replies.next;
        },
      },
      open: () => Promise.reject(new Error("A run opens a Benchmark that can run")),
      openToRun: async () => {
        opened.push("opened");
        return benchmark;
      },
    });
    return { code, printed: lines.join("\n") };
  };
  const report = async () => (await brain.read(`${RESULTS}/report.md`))!;
  /** The report's rows, cell by cell. */
  const rows = async () =>
    (await report())
      .split("\n\n")
      .find((part) => part.startsWith("| Task"))!
      .split("\n")
      .slice(2)
      .map((line) => line.slice(2, -2).split(" | ").map((cell) => cell.trim()));
  const records = async () => {
    const folder = join(dataDir, "benchmarks", "2026-01-31-0915", "runs");
    const names = (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
    return Promise.all(names.map(async (name) => JSON.parse(await readFile(join(folder, name), "utf8")) as BenchmarkRunRecord));
  };
  return { root, repo, dataDir, copies, runner, images, brain, checked, benchmark, run, said, opened, replies, report, rows, records };
}

/** Nothing was started: no agent, no test, no image, no copy, and nothing kept. */
async function expectNothingStarted({ runner, images, dataDir, said, brain }: Awaited<ReturnType<typeof setup>>) {
  expect([runner.runs, runner.testRuns, runner.leftoverStops, images.ensured]).toEqual([[], [], 0, 0]);
  expect(said).not.toContain("allowed");
  expect((await readdir(dataDir)).filter((name) => name !== "checked-tasks.json")).toEqual([]);
  expect(await brain.list("benchmark/results")).toEqual([]);
}

describe.concurrent("what benchmark run asks first", () => {
  it("shows the tasks, the sides, the model and the most it can spend, and starts only after a yes", async () => {
    const { run, said, opened } = await setup({ tasks: ["one", "two"] });

    const { code, printed } = await run();

    expect(code).toBe(0);
    const plan = printed.slice(0, printed.indexOf("Type yes to start"));
    expect(plan).toMatch(/Tasks: +one, two$/m);
    expect(plan).toMatch(/Sides: +Baseline, on claude-sonnet-5-5/);
    expect(plan).toMatch(/Claude: +the API key in the env file/);
    expect(plan).toMatch(/up to \$30\.00: \$15\.00 for each Benchmark run/);
    expect(plan).not.toContain("An Order");
    expect(said).toEqual(["asked", "allowed", "spending", "spending"]);
    expect(opened).toEqual(["opened", "closed"]);
  });

  it.each(["", "y", "no", "yes please", "yess", "\u0003"])("starts nothing when the answer is %j", async (answer) => {
    const world = await setup({ answer });

    const { code, printed } = await world.run();

    expect(code).toBe(1);
    expect(printed).toContain("Nothing was started and nothing was spent.");
    await expectNothingStarted(world);
    expect(world.opened).toEqual(["opened", "closed"]);
  });

  it("refuses without someone at a terminal, before it opens or asks anything", async () => {
    const world = await setup({ isTTY: false });

    for (const args of [[], ["--pretend"]]) expect(await world.run(...args)).toEqual({ code: 1, printed: expect.stringMatching(/only when someone types yes in a terminal/) });

    expect([world.opened, world.said]).toEqual([[], []]);
    await expectNothingStarted(world);
  });

  it("runs only the tasks and sides it is given", async () => {
    const { run, runner, rows } = await setup({ tasks: ["one", "two", "three"] });

    await run("three", "one", "--side", "baseline");

    expect(runner.runs.map(({ request }) => request.orderId)).toEqual(["benchmark-three", "benchmark-one"]);
    expect((await rows()).map(([task, side]) => [task, side])).toEqual([["three", "Baseline"], ["one", "Baseline"]]);
  });

  it.each([
    ["an unknown task", ["one", "nope"], /no task called nope.*one/i],
    ["an unknown side", ["one", "--side", "factoree"], /no side called factoree.*baseline/i],
  ])("refuses %s before it asks", async (_what, args, message) => {
    const world = await setup();

    const { code, printed } = await world.run(...args);

    expect([code, world.said]).toEqual([1, []]);
    expect(printed).toMatch(message);
    await expectNothingStarted(world);
  });

  it("refuses a task that check hasn't found ready as its page is now", async () => {
    const world = await setup({ tasks: ["one", "two"] });
    await world.brain.commit({ message: "Edit", pages: [{ path: "benchmark/tasks/two.md", content: `${taskPage(world.repo)}\n` }] });

    const { code, printed } = await world.run();

    expect([code, world.said]).toEqual([1, []]);
    expect(printed).toMatch(/two: check hasn't found it ready.*benchmark -- check two/);
    expect(printed).not.toMatch(/one: check/);
    await expectNothingStarted(world);
  });

  it("refuses a task whose page is wrong, naming what is", async () => {
    const world = await setup();
    await world.brain.commit({ message: "Edit", pages: [{ path: "benchmark/tasks/one.md", content: taskPage(world.repo).replace(/^- Real change.*$/m, "") }] });

    expect((await world.run()).printed).toMatch(/one: Real change is missing/);
    await expectNothingStarted(world);
  });

  it("refuses when the factory has no Claude credential, before it asks", async () => {
    const world = await setup({ changes: () => ({ claude: { ok: false, problem: "The factory has no Claude credential." } }) });

    const { code, printed } = await world.run();

    expect([code, world.said]).toEqual([1, []]);
    expect(printed).toContain("The factory has no Claude credential.");
    await expectNothingStarted(world);
  });
});

describe.concurrent("the Baseline's run", () => {
  it("gets the task's request alone, on the Implementer's model, in the task's image, from a fresh copy of the starting commit", async () => {
    const dockerfile = "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n";
    const world = await setup();
    const page = taskPage(world.repo, { request: "Greet a visitor by the name they give.\n\nKeep it short.", added: { ...ADDED_FILES, ".sandcastle/Dockerfile": dockerfile } });
    await world.brain.commit({ message: "Edit", pages: [{ path: "benchmark/tasks/one.md", content: page }] });
    await world.checked.record("one", page, true);
    let started = "";
    world.runner.sessionWork = async (request) => {
      const clone = await world.copies.localRepos.clone(request.targetRepo!);
      started = await git(clone, "log", "--format=%s", "main");
      // What it could read of the hidden tests while it works: nothing, in any object of the copy.
      expect(await git(clone, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").then((all) => Promise.all(all.split("\n").map((id) => git(clone, "cat-file", "-p", id))))).not.toEqual(expect.arrayContaining([expect.stringContaining("no greeting for Ada")]));
      return { files: SOLVES, costUsd: 1 };
    };

    expect((await world.run()).code).toBe(0);

    expect(world.runner.runs.map(({ request }) => request)).toEqual([
      {
        role: "baseline",
        prompt: "Greet a visitor by the name they give.\n\nKeep it short.",
        orderId: "benchmark-one",
        targetRepo: "local/one",
        baseBranch: "main",
        image: world.images.repoBuilds[0]!.image,
        model: "claude-sonnet-5-5",
        budgetUsd: 15,
        plainSession: true,
      },
    ]);
    expect(started.split("\n")).toEqual(["Add the agent docs and the sandbox setup", "Say hello", "Start"]);
    expect(new Set(world.runner.testRuns.map(({ request }) => request.image))).toEqual(new Set([world.images.repoBuilds[0]!.image]));
  });

  it("goes one at a time, each scored before the next starts, on what an earlier command left stopped", async () => {
    const { run, runner, said } = await setup({
      tasks: ["one", "two"],
      work: () => {
        said.push(`tests so far: ${runner.testRuns.length}, stopped: ${runner.leftoverStops}`);
        return { files: SOLVES, costUsd: 1 };
      },
    });

    await run();

    expect(said.filter((line) => line.startsWith("tests"))).toEqual(["tests so far: 0, stopped: 1", "tests so far: 2, stopped: 1"]);
  });

  it("leaves nothing of the copies, and the Target Repo as it was", async () => {
    const { run, repo, dataDir } = await setup();
    const state = async () => [await git(repo.folder, "for-each-ref"), await git(repo.folder, "status", "--porcelain"), await git(repo.folder, "count-objects", "-v")];
    const before = await state();

    await run();

    expect(await state()).toEqual(before);
    for (const folder of ["folders", "repos"]) expect((await readdir(join(dataDir, folder), { recursive: true })).filter((path) => path.includes("one"))).toEqual([]);
  });
});

describe("the three sides", () => {
  it("start from the same commit, files, image and request, all by default, and are scored and reported alike", async () => {
    const starts: Record<string, { commit: string; files: string; image: string; request: string }> = {};
    const reviews: Record<string, number> = {};
    const world = await setup({
      changes: ({ copies, dataDir, sides }) => {
        const evidence = new InMemoryEvidenceStore();
        const canned = cannedOrderRunner((targetRepo) => copies.localRepos.clone(targetRepo), () => SOLVES, { ticketRunMs: 10, reviewRunMs: 10, evidenceStore: evidence });
        const order = { runner: canned, supervisor: new CannedSupervisor(), copies, evidence, brain: { serve() {} }, settings: { ...DEFAULT_SETTINGS, assessEveryMs: 0 }, dataDir };
        return {
          sides: [...sides, factory(order), factory({ ...order, withoutReviewers: true })].map((side) => ({
            ...side,
            run: async (request) => {
              const { clone } = request.copy;
              starts[side.name] = { commit: await git(clone, "rev-parse", "main"), files: await git(clone, "ls-tree", "-r", "main"), image: request.image, request: request.task.request };
              const before = canned.runs.length;
              const outcome = await side.run(request);
              reviews[side.name] = canned.runs.slice(before).filter((run) => run.request.ticketId !== undefined && run.request.readOnly === true).length;
              return outcome;
            },
          })),
        };
      },
    });

    const { code, printed } = await world.run();

    expect(code).toBe(0);
    expect(Object.keys(starts)).toEqual(["baseline", "factory", "factory-without-reviewers"]);
    expect(starts.baseline).toMatchObject({ request: "Greet a visitor by the name they give.", files: expect.stringContaining("docs/agents/run-recipe.md") });
    expect(starts.factory).toEqual(starts.baseline);
    expect(starts["factory-without-reviewers"]).toEqual(starts.baseline);
    expect(reviews).toEqual({ baseline: 0, factory: expect.any(Number), "factory-without-reviewers": 0 });
    expect(reviews.factory).toBeGreaterThan(0);

    expect(printed).toMatch(/up to \$45\.00: \$15\.00 for each Benchmark run/);
    expect(printed).toMatch(/An Order starts no turn once its Cost, with \$5\.00 for each turn cut short, reaches the cap\. .* over by up to \$5\.00, or up to \$40\.00 while 8 Reviewers work at once\./);
    expect((await world.rows()).map((row) => [...row.slice(0, 5), ...row.slice(6)])).toEqual([
      ["one", "Baseline", "yes", "no", "$1.25", "", "[diff](01-one-baseline.md)"],
      ["one", "Factory", "yes", "no", "$1.60", "", "[diff](02-one-factory.md)"],
      ["one", "Factory without Reviewers", "yes", "no", "$1.20", "", "[diff](03-one-factory-without-reviewers.md)"],
    ]);
    const text = await world.report();
    const totals = text.split("## Totals for each side\n\n")[1]!.split("\n\n")[0]!.split("\n").slice(2);
    expect(totals.map((line) => line.split("|").slice(1, 5).map((cell) => cell.trim()))).toEqual([
      ["Baseline", "1 of 1", "0", "$1.25"],
      ["Factory", "1 of 1", "0", "$1.60"],
      ["Factory without Reviewers", "1 of 1", "0", "$1.20"],
    ]);
    expect(text).toContain("Spent: $4.05 of its $100.00 stop");
    expect(text).toMatch(/one, Factory: Its Cost: PM \$0\.10, Implementers \$1\.00.*Reviewers/);
    expect(text).toMatch(/one, Factory without Reviewers: Its Cost: PM \$0\.10, Implementers \$1\.00, Verifier \$0\.10\./);
    // What was scored is each Integration Branch: every Ticket's work.
    for (const page of ["02-one-factory", "03-one-factory-without-reviewers"]) expect(await world.brain.read(`${RESULTS}/${page}.md`)).toMatch(/\+echo Hello \$1[^]*tickets\//);
  }, 120_000);
});

describe.concurrent("the report", () => {
  it("tells solved, not solved, existing tests broken and stopped at the cap apart", async () => {
    const work: Record<string, PretendWork> = {
      "benchmark-solved": { files: SOLVES, costUsd: 1.25 },
      "benchmark-not-solved": { files: { "notes.md": "I tried.\n" }, costUsd: 2 },
      "benchmark-broke": { files: { ...SOLVES, "test.sh": "echo it broke; exit 1\n" }, costUsd: 3 },
      // It had solved it, but at its cap that doesn't count.
      "benchmark-capped": { files: SOLVES, costUsd: 15.02, failure: { reason: "It reached its per-Run budget of $15.00.", budgetReached: true } },
    };
    const { run, rows, report, brain } = await setup({ tasks: ["solved", "not-solved", "broke", "capped"], work: (request) => work[request.orderId]! });

    const { code, printed } = await run();

    expect(code).toBe(0);
    expect(await rows()).toEqual([
      ["broke", "Baseline", "no", "yes", "$3.00", "4m 10s", "", "[diff](01-broke-baseline.md)"],
      ["capped", "Baseline", "no", "no", "$15.02", "4m 10s", "at its $15.00 cap", "[diff](02-capped-baseline.md)"],
      ["not-solved", "Baseline", "no", "no", "$2.00", "4m 10s", "", "[diff](03-not-solved-baseline.md)"],
      ["solved", "Baseline", "yes", "no", "$1.25", "4m 10s", "", "[diff](04-solved-baseline.md)"],
    ]);
    const text = await report();
    expect(printed).toContain(text);
    expect(text).toContain(`Factory commit: ${"f".repeat(40)}`);
    expect(text).toMatch(/Baseline: claude-sonnet-5-5 \(session\)/);
    expect(text).toMatch(/One Benchmark run per task and side shows only big differences/);
    expect(text).toMatch(/can't see a side that weakened an existing test/);
    expect(text).toMatch(/Spent: \$21\.27 .*isn't in the factory's monthly total/);
    // Every page says how its run's tests went, with the end of what they printed.
    expect(await brain.read(`${RESULTS}/01-broke-baseline.md`)).toMatch(/Test command: failed[^]*it broke/);
    expect(await brain.read(`${RESULTS}/03-not-solved-baseline.md`)).toMatch(/Hidden tests: failed[^]*no greeting for Ada/);
  });

  it("keeps each run's final diff, without the hidden tests, in the Brain and in the state folder", async () => {
    const { run, brain, dataDir } = await setup({ work: () => ({ files: { ...SOLVES, "docs/notes.md": "```sh\necho hi\n```\n" }, costUsd: 1 }) });

    await run();

    const page = (await brain.read(`${RESULTS}/01-one-baseline.md`))!;
    const file = await readFile(join(dataDir, "benchmarks", "2026-01-31-0915", "runs", "01-one-baseline.diff"), "utf8");
    expect(file).toContain("+echo Hello $1");
    // The diff has a fence of its own, so the page's is longer.
    expect(page).toContain(`\n\`\`\`\`diff\n${file.trimEnd()}\n\`\`\`\`\n`);
    for (const text of [page, file]) expect(text).not.toContain(HIDDEN_TEST.path);
  });

  it("gives a range for a Cost when the session was cut off before it gave one, and counts it at its cap", async () => {
    const { run, rows, report, records } = await setup({ work: () => ({ failure: { reason: "The sandbox died", costUnknown: true } }) });

    await run();

    expect((await rows())[0]![4]).toBe("$0.00 to $15.00");
    expect(await report()).toMatch(/Spent: at most \$15\.00/);
    expect((await records()).map(countedUsd)).toEqual([15]);
  });

  it.each([
    ["finished", {}],
    ["was stopped at its cap", { failure: { reason: "It reached its per-Run budget.", budgetReached: true } }],
  ] satisfies [string, PretendWork][])("counts a session at its cap when it %s without giving its Cost", async (_how, ending) => {
    const { run, rows, records } = await setup({ work: () => ({ files: SOLVES, ...ending }) });

    await run();

    expect((await rows())[0]![4]).toBe("$0.00 to $15.00");
    expect((await records()).map(countedUsd)).toEqual([15]);
  });

  it.each([
    ["its sandbox didn't start", { reason: "The sandbox failed to start: no space left", sandbox: true }],
    ["the gateway is down", { reason: "The sandbox gateway is down", gatewayDown: true }],
    ["it didn't start as a plain session", { reason: "it loaded the plugin x", retry: false }],
  ] satisfies [string, PretendWork["failure"]][])("gives no score to a run when %s, and goes on with the others", async (_what, failure) => {
    const { run, rows, runner } = await setup({ tasks: ["one", "two"], work: (request) => (request.orderId === "benchmark-one" ? { failure } : { files: SOLVES, costUsd: 1 }) });

    expect((await run()).code).toBe(1);

    expect((await rows()).map((row) => row.slice(2, 7))).toEqual([
      ["no score", "–", "$0.00", "4m 10s", "not run"],
      ["yes", "no", "$1.00", "4m 10s", ""],
    ]);
    expect(runner.testRuns).toHaveLength(2);
  });

  it("gives no score when the image can't be built or the tests couldn't run", async () => {
    const image = await setup();
    image.images.built = false;
    for (let n = 0; n < 3; n += 1) image.images.failNext();
    await image.run();
    expect((await image.rows())[0]!.slice(2, 7)).toEqual(["no score", "–", "$0.00", "0s", "not run"]);
    expect(image.runner.runs).toEqual([]);

    const tests = await setup();
    tests.runner.testResult = (request) => (request.test.command === HIDDEN_TEST.command ? { outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true } : undefined);
    await tests.run();
    expect((await tests.rows())[0]!.slice(2, 7)).toEqual(["no score", "no", "$1.25", "4m 10s", ""]);
    expect(await tests.report()).toMatch(/hidden tests couldn't run: Cannot connect to the Docker daemon\./);
  });

  it.each([
    ["Claude's credit runs out", { reason: "Credit balance is too low", account: { kind: "credit", message: "Credit balance is too low" } }],
    ["Claude refuses the credential", { reason: "Invalid API key", account: { kind: "credential", message: "Invalid API key" } }],
    ["the plan's limit is hit", { reason: "You've hit your session limit", planLimit: { message: "You've hit your session limit" } }],
  ] satisfies [string, PretendWork["failure"]][])("stops the Benchmark when %s, says so, and gives that run no score", async (_what, failure) => {
    const { run, rows, report, runner } = await setup({ tasks: ["one", "three", "two"], work: (request) => (request.orderId === "benchmark-one" ? { files: SOLVES, costUsd: 1 } : { files: SOLVES, costUsd: 0.5, failure }) });

    const { code } = await run();

    expect(code).toBe(1);
    expect(runner.runs).toHaveLength(2);
    // The first run's alone: the refused one's work isn't scored.
    expect(runner.testRuns).toHaveLength(2);
    expect((await rows())[1]!.slice(2, 7)).toEqual(["no score", "–", "$0.50", "4m 10s", "refused by Claude"]);
    const text = await report();
    expect(text).toContain(`Stopped early:** Claude refused the work, so no other run was started: ${failure.reason}`);
    expect(text).toMatch(/## Not started\n\n- two, Baseline\n/);
  });
});

describe.concurrent("a Benchmark's results", () => {
  it("has each run on disk, with its cap, before the side starts", async () => {
    let during: BenchmarkRunRecord[] = [];
    const world = await setup();
    world.runner.sessionWork = async () => {
      during = await world.records();
      return { files: SOLVES, costUsd: 1 };
    };

    await world.run();

    expect(during).toEqual([{ id: "01-one-baseline", task: "one", side: "baseline", capUsd: 15, startedAt: "2026-01-31T09:15:00.000Z", factoryCommit: "f".repeat(40), models: { session: "claude-sonnet-5-5" } }]);
    expect(during.map(countedUsd)).toEqual([15]);
    expect(await world.records()).toMatchObject([{ id: "01-one-baseline", ended: { ending: { kind: "finished" }, costUsd: 1, costKnown: true, ms: 0, modelsUsed: ["claude-sonnet-5-5"], score: { hiddenTests: { outcome: "passed" }, existingTests: { outcome: "passed" } } } }]);
  });

  it("counts a side that broke as a run without a score whose Cost is unknown", async () => {
    const { run, rows, records } = await setup({ changes: ({ sides }) => ({ sides: [{ ...sides[0]!, run: () => Promise.reject(new Error("a bug")) }] }) });

    expect((await run()).code).toBe(1);

    expect((await rows())[0]!.slice(2, 7)).toEqual(["no score", "–", "$0.00 to $15.00", "0s", "not run"]);
    expect((await records()).map(countedUsd)).toEqual([15]);
  });

  it("tries the Brain again when the live factory is writing to it, and keeps the results beside it if it never can", async () => {
    let fails = 2;
    const commit = vi.fn();
    const busy = await setup({
      changes: ({ brain }) => ({
        brain: {
          list: (dir) => brain.list(dir),
          read: (path) => brain.read(path),
          commit: async (change) => {
            commit();
            if (fails-- > 0) throw new Error("Unable to create '.git/index.lock': File exists.");
            await brain.commit(change);
          },
        },
      }),
    });
    expect((await busy.run()).code).toBe(0);
    expect(busy.said.filter((line) => line.startsWith("slept"))).toHaveLength(2);
    expect(await busy.report()).toContain("| one ");

    fails = Infinity;
    const never = await setup({ changes: ({ brain }) => ({ brain: { list: (dir) => brain.list(dir), read: (path) => brain.read(path), commit: () => Promise.reject(new Error("read-only")) } }) });
    const { code, printed } = await never.run();
    expect(code).toBe(1);
    expect(printed).toMatch(/couldn't be put in the Brain \(read-only\)/);
    expect(await readFile(join(never.dataDir, "benchmarks", "2026-01-31-0915", "report.md"), "utf8")).toContain("| one ");
  });

  it("are a new Benchmark's with --new, even in the same minute, and otherwise the latest one's", async () => {
    const { run, dataDir } = await setup({ tasks: ["one", "two"], changes: () => ({ now: () => new Date("2026-01-31T09:15:00Z") }) });

    // Enough of them that the latest isn't the last by its letters.
    for (let n = 0; n < 11; n += 1) expect(planOf((await run("one", "--new")).printed)).toMatch(/a new one/);

    expect(await readdir(join(dataDir, "benchmarks"))).toHaveLength(11);
    expect(planOf((await run()).printed)).toMatch(/Benchmark: +2026-01-31-0915-11, carried on/);
    expect(await readdir(join(dataDir, "benchmarks"))).toHaveLength(11);
  });
});

/** The part of what a command printed that it showed before asking. */
const planOf = (printed: string) => printed.slice(0, printed.indexOf("Type yes to start"));

/** Work that never ends: the command is killed while it waits. */
const forever = () => new Promise<never>(() => {});

/** Starts a command that dies once `reached` says so, and leaves everything as it was at that moment. */
async function killed(world: Awaited<ReturnType<typeof setup>>, reached: () => boolean, ...args: string[]): Promise<void> {
  void world.run(...args);
  await vi.waitFor(() => expect(reached()).toBe(true), { timeout: 30_000 });
}

describe.concurrent("one stop over all of a Benchmark's spending", () => {
  it("adds the spend and results of a later command to the earlier ones', and shows what is spent, left and still to do first", async () => {
    const { run, rows, report, runner, brain } = await setup({ tasks: ["one", "two", "three"], work: () => ({ files: SOLVES, costUsd: 12.5 }) });

    const pilot = await run("one");
    expect(pilot.code).toBe(0);
    expect(planOf(pilot.printed)).toMatch(/Benchmark: +a new one/);
    expect(planOf(pilot.printed)).toMatch(/\$100\.00 .*nothing spent yet/);
    const { code, printed } = await run();

    expect(code).toBe(0);
    const plan = planOf(printed);
    expect(plan).toMatch(/Benchmark: +2026-01-31-0915, carried on/);
    expect(plan).toMatch(/\$12\.50 spent already, \$87\.50 left of its \$100\.00 stop/);
    expect(plan).toMatch(/Runs: +2 Benchmark runs to do, one at a time\n +three, Baseline\n +two, Baseline\n +1 has its score and won't run again/);
    expect(plan).toMatch(/up to \$30\.00: \$15\.00 for each Benchmark run/);
    // The finished run wasn't repeated.
    expect(runner.runs.map(({ request }) => request.orderId)).toEqual(["benchmark-one", "benchmark-three", "benchmark-two"]);
    expect((await rows()).map(([task, , solved]) => [task, solved])).toEqual([["one", "yes"], ["three", "yes"], ["two", "yes"]]);
    expect(await report()).toMatch(/Spent: \$37\.50 of its \$100\.00 stop/);
    expect(new Set((await brain.list("benchmark/results")).map((path) => path.split("/")[2]))).toEqual(new Set(["2026-01-31-0915"]));
  });

  it("starts a run only if its full cap still fits, and lists the ones it didn't start", async () => {
    const { run, rows, report, runner } = await setup({ tasks: ["a", "b", "c", "d"], work: () => ({ files: SOLVES, costUsd: 5 }) });

    // 5 + 5 + 15 is 25: c's cap fits exactly. After it, 15 spent and 10 left.
    const { code, printed } = await run("--stop", "25");

    expect(code).toBe(1);
    expect(planOf(printed)).toMatch(/up to \$25\.00/);
    expect(runner.runs).toHaveLength(3);
    expect(await rows()).toHaveLength(3);
    expect(await report()).toMatch(/Stopped early:\*\* \$10\.00 is left of its \$25\.00 stop, less than the \$15\.00 cap of a Benchmark run/);
    expect(await report()).toMatch(/## Not started\n\n- d, Baseline\n/);
  });

  it("counts what a run really cost when it went over its cap, and says so", async () => {
    const { run, report, runner } = await setup({ tasks: ["a", "b", "c"], work: () => ({ files: SOLVES, costUsd: 19 }) });

    await run("--stop", "50", "--cap", "15");

    // 38 spent: 12 is left, not 20.
    expect(runner.runs).toHaveLength(2);
    expect(await report()).toMatch(/a, Baseline: It went \$4\.00 over its \$15\.00 cap\./);

    const over = await setup({ work: () => ({ files: SOLVES, costUsd: 19 }) });
    await over.run("--stop", "15");
    expect(await over.report()).toMatch(/Spent: \$19\.00 of its \$15\.00 stop.*\$4\.00 over/);
  });

  it("starts nothing when no run fits under what is left, and says how to go on", async () => {
    const world = await setup({ tasks: ["a", "b"], work: () => ({ files: SOLVES, costUsd: 5 }) });
    await world.run("a", "--stop", "15");
    world.said.length = 0;

    const { code, printed } = await world.run();

    expect([code, world.said]).toEqual([1, []]);
    expect(printed).toMatch(/Nothing was started: \$10\.00 is left of its \$15\.00 stop, less than the \$15\.00 cap of a Benchmark run.*--stop/);
    expect(world.runner.runs).toHaveLength(1);

    expect((await world.run("--stop", "20")).code).toBe(0);
    expect(await world.report()).toMatch(/Spent: \$10\.00 of its \$20\.00 stop/);
    expect(await world.report()).not.toMatch(/Stopped early/);
  });

  it("keeps the stop and the cap it was given for later commands, once they were agreed to", async () => {
    const { run, runner, replies } = await setup({ tasks: ["a", "b", "c"] });
    await run("a", "--stop", "60", "--cap", "7.5");

    replies.next = "no";
    const { printed } = await run("b", "--stop", "$80", "--cap", "9");
    expect(planOf(printed)).toMatch(/left of its \$80\.00 stop/);
    expect(planOf(printed)).toMatch(/up to \$9\.00/);
    replies.next = "yes";
    expect(planOf((await run("b")).printed)).toMatch(/left of its \$60\.00 stop/);
    await run("c", "--cap", "4");

    expect(runner.runs.map(({ request }) => request.budgetUsd)).toEqual([7.5, 7.5, 4]);
  });

  it.each([["--stop", "0"], ["--stop", "lots"], ["--stop", ""], ["--cap", "-3"], ["--cap", "Infinity"], ["--cap", "0x10"], ["--cap", "1e3"], ["--stop", "0.001"]])("refuses %s %j before it opens anything", async (option, amount) => {
    const world = await setup();

    const { code, printed } = await world.run(`${option}=${amount}`);

    expect([code, world.opened]).toEqual([2, []]);
    expect(printed).toMatch(new RegExp(`${option} takes an amount in dollars`));
  });

  it("starts nothing when the earlier spend can't be read, unless it is to start a new one", async () => {
    const world = await setup({ tasks: ["a", "b"] });
    await world.run("a");
    const folder = join(world.dataDir, "benchmarks", "2026-01-31-0915");
    world.said.length = 0;

    for (const file of ["runs/01-a-baseline.json", "benchmark.json"]) {
      const whole = await readFile(join(folder, file), "utf8");
      for (const broken of ["{ half", "null", "{}"]) {
        await writeFile(join(folder, file), broken);
        await expect(world.run("b")).rejects.toThrow(/can't be read, so what it spent isn't known.*--new/s);
      }
      await writeFile(join(folder, file), whole);
    }
    expect([world.said, world.runner.runs.length]).toEqual([[], 1]);

    await writeFile(join(folder, "benchmark.json"), "{ half");
    expect((await world.run("b", "--new")).code).toBe(0);
  });
});

describe.concurrent("carrying a Benchmark on", () => {
  const COST = 6;
  /** Each point of a run at which the command may die, and what the run then counts for. */
  const points: [string, (world: Awaited<ReturnType<typeof setup>>) => () => boolean, { counts: number; again: boolean }][] = [
    [
      "while its copy was made",
      ({ benchmark, copies }) => {
        let making = false;
        Object.assign(benchmark, { copies: { ...copies, make: () => ((making = true), forever()) } });
        return () => making;
      },
      { counts: 0, again: true },
    ],
    [
      "while its image was built",
      ({ images }) => {
        images.built = false;
        images.holdNext();
        return () => images.builds === 1;
      },
      { counts: 0, again: true },
    ],
    [
      "at work, before it reported any Cost",
      ({ runner }) => {
        let working = false;
        runner.sessionWork = () => ((working = true), forever());
        return () => working;
      },
      { counts: 15, again: true },
    ],
    [
      "at work, with less than its cap reported",
      ({ benchmark }) => {
        let reported = false;
        Object.assign(benchmark, { sides: [{ ...benchmark.sides[0]!, run: ({ spent }: SideRequest) => (spent(9), (reported = true), forever()) }] });
        return () => reported;
      },
      { counts: 15, again: true },
    ],
    [
      "at work, with more than its cap reported",
      ({ benchmark }) => {
        let reported = false;
        Object.assign(benchmark, { sides: [{ ...benchmark.sides[0]!, run: ({ spent }: SideRequest) => (spent(16), spent(22.5), (reported = true), forever()) }] });
        return () => reported;
      },
      { counts: 22.5, again: true },
    ],
    [
      "while its score went into the Brain",
      ({ benchmark, brain }) => {
        let committing = false;
        Object.assign(benchmark, { brain: { list: (dir: string) => brain.list(dir), read: (path: string) => brain.read(path), commit: () => ((committing = true), forever()) } });
        return () => committing;
      },
      { counts: COST, again: false },
    ],
  ];

  it.each(points)("counts a run cut off %s in full, and starts it again only if it has no score", async (_when, dies, { counts, again }) => {
    const world = await setup({ work: () => ({ files: SOLVES, costUsd: COST }) });
    const { benchmark, runner } = world;
    const whole = { ...benchmark };
    const { sessionWork } = runner;
    await killed(world, dies(world));
    Object.assign(benchmark, whole);
    runner.sessionWork = sessionWork;
    delete (runner as Partial<HostRunner>).runTests;
    const before = await world.records().catch(() => []);
    expect(before.reduce((sum, run) => sum + countedUsd(run), 0)).toBe(counts);
    const [runs, stops] = [runner.runs.length, runner.leftoverStops];

    const { code, printed } = await world.run();

    expect(code).toBe(0);
    expect(runner.runs.length - runs).toBe(again ? 1 : 0);
    if (again) {
      expect(planOf(printed)).toMatch(counts === 0 ? /nothing spent yet/ : new RegExp(`\\$${counts.toFixed(2)} spent already`));
      // Its sandbox, which outlives a killed command, was stopped.
      expect(runner.leftoverStops - stops).toBe(1);
    }
    // One row, with its result; what it cost before is still counted.
    expect((await world.rows()).map((row) => row.slice(0, 5))).toEqual([["one", "Baseline", "yes", "no", "$6.00"]]);
    expect(await world.report()).toMatch(new RegExp(`Spent: ${again && counts > COST ? "at most " : ""}\\$${((again ? COST : 0) + counts).toFixed(2)} of`));
    // The first start's record is as the killed command left it.
    expect((await world.records()).slice(0, before.length)).toEqual(before);
  });

  it("says on the plan and the report which runs start again, and why", async () => {
    const world = await setup();
    let working = false;
    const sessionWork = world.runner.sessionWork;
    world.runner.sessionWork = () => ((working = true), forever());
    await killed(world, () => working);
    world.runner.sessionWork = sessionWork;

    const { printed } = await world.run();

    expect(planOf(printed)).toMatch(/one, Baseline, again: cut off/);
    expect(await world.report()).toMatch(/- one, Baseline: It was started 2 times\. What came before cost at most \$15\.00: cut off\./);
  });

  it.each([
    ["Claude's credit ran out", { reason: "Credit balance is too low", account: { kind: "credit", message: "Credit balance is too low" } }],
    ["the plan's limit was hit", { reason: "You've hit your session limit", planLimit: { message: "You've hit your session limit" } }],
  ] satisfies [string, PretendWork["failure"]][])("starts a run again that stopped because %s, and those it kept from starting", async (_what, failure) => {
    let refused = true;
    const { run, rows, report, runner } = await setup({ tasks: ["one", "three", "two"], work: (request) => (refused && request.orderId === "benchmark-three" ? { costUsd: 0.5, failure } : { files: SOLVES, costUsd: 1 }) });
    const first = await run();
    expect(first.code).toBe(1);
    expect(first.printed).toMatch(/same command again/);
    expect(await report()).toMatch(/## No score yet\n\n.*again.*\n\n- three, Baseline: refused by Claude\n/);

    refused = false;
    expect((await run()).code).toBe(0);

    expect(runner.runs.map(({ request }) => request.orderId)).toEqual(["benchmark-one", "benchmark-three", "benchmark-three", "benchmark-two"]);
    expect((await rows()).map((row) => [row[0], row[2]])).toEqual([["one", "yes"], ["three", "yes"], ["two", "yes"]]);
    expect(await report()).toMatch(/Spent: \$3\.50 of/);
    expect(await report()).not.toMatch(/Stopped early|Not started|No score yet/);
  });

  it("warns that carrying on a new Benchmark takes the same command without --new", async () => {
    const { run } = await setup({ work: () => ({ failure: { reason: "no credit", account: { kind: "credit", message: "no credit" } } }) });

    expect((await run("--new")).printed).toMatch(/same command again, without --new,/);
  });

  it("asks and spends nothing when every run has its score, and puts the results in the Brain again", async () => {
    const world = await setup({ tasks: ["one", "two"] });
    await world.run("one");
    world.said.length = 0;
    const commit = vi.spyOn(world.brain, "commit");

    const { code, printed } = await world.run("one");

    expect([code, world.said, world.runner.runs.length]).toEqual([0, [], 1]);
    expect(printed).toMatch(/has its score already.*--new/s);
    expect(commit).toHaveBeenCalledOnce();
  });

  it("keeps the runs an earlier command planned on the report, whatever a later one names", async () => {
    let refused = true;
    const { run, report } = await setup({ tasks: ["a", "b", "c"], work: () => (refused ? { failure: { reason: "no credit", account: { kind: "credit", message: "no credit" } } } : { files: SOLVES, costUsd: 1 }) });
    await run("a", "b");
    refused = false;

    expect((await run("c")).code).toBe(1);

    expect(await report()).toMatch(/## Not started\n\n- b, Baseline\n/);
    expect(await report()).toMatch(/## No score yet\n\n.*\n\n- a, Baseline: refused by Claude\n/);
  });

  it("says so when the factory's commit, a side's models or the cap changed between its runs", async () => {
    const world = await setup({ tasks: ["a", "b", "c"] });
    await world.run("a");
    await world.run("b");
    expect(await world.report()).not.toMatch(/It changed between runs|\(runs? \d/);

    Object.assign(world.benchmark, { factoryCommit: "e".repeat(40), sides: [baseline({ runner: world.runner, model: "claude-opus-5-5" })] });
    await world.run("c", "--cap", "10");

    const text = await world.report();
    expect(text).toMatch(/\*\*It changed between runs:\*\* the factory's commit, the Baseline's models and the cap/);
    expect(text).toContain(`Factory commit: ${"f".repeat(40)} (runs 01, 02), ${"e".repeat(40)} (run 03)`);
    expect(text).toMatch(/Baseline: claude-sonnet-5-5 \(session\) \(runs 01, 02\), claude-opus-5-5 \(session\) \(run 03\)/);
  });
});

/** Kills a command while it runs its first test, so the side is done and paid for, with no score. */
async function killedWhileScoring(world: Awaited<ReturnType<typeof setup>>, ...args: string[]): Promise<void> {
  let testing = false;
  world.runner.runTests = () => ((testing = true), forever());
  await killed(world, () => testing, ...args);
  delete (world.runner as Partial<HostRunner>).runTests;
}

const KEPT_DIFF = ["benchmarks", "2026-01-31-0915", "runs", "01-one-baseline.diff"];

describe.concurrent("work that is done but has no score", () => {
  it("is scored when the Benchmark carries on, for free, without its side", async () => {
    const world = await setup({ tasks: ["one", "two"] });
    await killedWhileScoring(world, "one");

    const { code, printed } = await world.run("one");

    expect(code).toBe(0);
    expect(planOf(printed)).toMatch(/Runs: +0 Benchmark runs to do, one at a time, after 1 to score, free\n +one, Baseline, to score, free\n/);
    expect(planOf(printed)).toMatch(/It spends nothing, unless a kept diff can't be used: then its side works again, for up to \$15\.00/);
    expect(world.runner.runs).toHaveLength(1);
    expect(await world.rows()).toEqual([["one", "Baseline", "yes", "no", "$1.25", "4m 10s", "", "[diff](01-one-baseline.md)"]]);
    expect(await world.report()).toMatch(/Spent: \$1\.25 of/);
    expect(await world.report()).not.toMatch(/started 2 times|No score yet/);
  });

  it("is scored on all the side did: binary files, modes, links, renames and deletions, whatever the owner's git shows of a diff", async () => {
    const world = await setup();
    const [side] = world.benchmark.sides;
    let worked = "";
    Object.assign(world.benchmark, {
      sides: [
        {
          ...side!,
          run: async ({ copy }: SideRequest) => {
            const work = join(world.root, "work");
            await git(world.root, "clone", "--quiet", copy.clone, work);
            await writeFile(join(work, "greet.sh"), "echo Hello $1\r\n  \n");
            await writeFile(join(work, "logo.bin"), Buffer.from([0, 255, 1, 13, 10, 0, 200]));
            await writeFile(join(work, "no newline at the end.txt"), "caf\u00e9");
            await writeFile(join(work, "empty"), "");
            await symlink("greet.sh", join(work, "a-link"));
            await chmod(join(work, "test.sh"), 0o755);
            await rename(join(work, "README.md"), join(work, "MOVED.md"));
            await rm(join(work, "docs/agents/agent-map.md"));
            await git(work, "add", "--all");
            await git(work, "commit", "--quiet", "-m", "Work");
            worked = await git(work, "rev-parse", "HEAD^{tree}");
            await git(copy.clone, "fetch", "--quiet", work, "HEAD:refs/heads/its-work");
            await git(copy.clone, "config", "diff.noprefix", "true");
            await git(copy.clone, "config", "diff.context", "0");
            return { ending: { kind: "finished" }, branch: "its-work", costUsd: 3, costKnown: true, modelsUsed: [] };
          },
        },
      ],
    });
    await killedWhileScoring(world);
    const scored: string[] = [];
    world.runner.testResult = (request) => {
      scored.push(request.branch);
      return { outcome: "passed" };
    };
    const trees: string[] = [];
    const { runTests } = world.runner;
    world.runner.runTests = async function (request, onResult) {
      trees.push(await git(await world.copies.localRepos.clone(request.targetRepo), "rev-parse", `${request.branch}^{tree}`));
      return runTests.call(this, request, onResult);
    };

    expect((await world.run()).code).toBe(0);

    // The hidden tests' run has them added; the Test command's is the side's work as it left it.
    expect(scored).toHaveLength(2);
    expect(trees[1]).toBe(worked);
  });

  it("is scored when the side changed nothing", async () => {
    const world = await setup({ work: () => ({ costUsd: 1 }) });
    await killedWhileScoring(world);

    expect((await world.run()).code).toBe(0);

    expect(world.runner.runs).toHaveLength(1);
    expect((await world.rows())[0]!.slice(2, 5)).toEqual(["no", "no", "$1.00"]);
  });

  it("is scored again when its tests couldn't run, and its side is never started for that", async () => {
    const world = await setup();
    const testResult = world.runner.testResult;
    world.runner.testResult = () => ({ outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true });
    expect((await world.run()).printed).toMatch(/same command again/);
    expect(await world.report()).toMatch(/## No score yet\n\n[^]*- one, Baseline: its work couldn't be scored\. Scoring it again is free/);

    // Still no Docker.
    expect((await world.run()).code).toBe(1);
    // Asked for once in a command.
    world.images.built = false;
    world.images.failNext();
    expect((await world.run()).code).toBe(1);
    expect((await world.rows())[0]!.slice(2, 5)).toEqual(["no score", "–", "$1.25"]);
    world.runner.testResult = testResult;

    expect((await world.run()).code).toBe(0);
    expect(world.runner.runs).toHaveLength(1);
    expect((await world.rows())[0]!.slice(2, 5)).toEqual(["yes", "no", "$1.25"]);
  });

  it("is scored even when nothing is left to spend and there is no Claude credential, before a run that doesn't fit", async () => {
    const world = await setup({ tasks: ["a", "b"] });
    await killedWhileScoring(world, "b", "--stop", "15");

    const { code, printed } = await world.run("--stop", "15");

    // a comes first, but its cap doesn't fit any more.
    expect(code).toBe(1);
    expect(planOf(printed)).toMatch(/It can spend up to \$0\.00/);
    expect((await world.rows()).map((row) => [row[0], row[2]])).toEqual([["b", "yes"]]);
    expect(await world.report()).toMatch(/## Not started\n\n- a, Baseline\n/);
    expect(world.runner.runs).toHaveLength(1);

    const bare = await setup();
    await killedWhileScoring(bare);
    Object.assign(bare.benchmark, { claude: { ok: false, problem: "The factory has no Claude credential." } });
    expect((await bare.run()).code).toBe(0);
  });

  it("keeps the work when the disk is what fails, rather than pay for it again", async () => {
    const world = await setup();
    await killedWhileScoring(world);
    const { copies } = world.benchmark;
    let objects = "";
    const make: typeof copies.make = async (...args) => {
      const copy = await copies.make(...args);
      objects = join(copy.clone, ".git", "objects");
      await chmod(objects, 0o500);
      return copy;
    };
    Object.assign(world.benchmark, { copies: { ...copies, make } });

    expect((await world.run()).code).toBe(1);
    expect(world.runner.runs).toHaveLength(1);
    expect(await world.report()).toMatch(/its work couldn't be scored \(git apply failed: .*\)\. Scoring it again is free/);

    await chmod(objects, 0o700);
    Object.assign(world.benchmark, { copies });
    expect((await world.run()).code).toBe(0);
    expect(world.runner.runs).toHaveLength(1);
  });

  it.each([
    ["is missing", (path: string) => rm(path), /its diff isn't there/],
    ["was cut short", async (path: string) => writeFile(path, (await readFile(path, "utf8")).split("diff --git").slice(0, -1).join("diff --git")), /its diff doesn't give the work/],
    ["doesn't apply", (path: string) => writeFile(path, "nonsense\n"), /its diff doesn't apply/],
  ])("has its side start again when the kept diff %s, and says why", async (_how, spoil, why) => {
    const world = await setup({ work: () => ({ files: { ...SOLVES, "notes.md": "Notes.\n" }, costUsd: 1.25 }) });
    await killedWhileScoring(world);
    await spoil(join(world.dataDir, ...KEPT_DIFF));

    const { code, printed } = await world.run();

    expect(code).toBe(0);
    expect(printed).toMatch(why);
    expect(world.runner.runs).toHaveLength(2);
    expect((await world.rows())[0]!.slice(2, 5)).toEqual(["yes", "no", "$1.25"]);
    expect(await world.report()).toMatch(new RegExp(`It was started 2 times\\. What came before cost \\$1\\.25: its work couldn't be scored \\(.*${why.source}`));
    expect(await world.report()).toMatch(/Spent: \$2\.50 of/);
  });
});

describe.concurrent("a session that broke off", () => {
  const brokeOff: PretendWork = { files: SOLVES, costUsd: 4, failure: { reason: "claude-code exited with code 137" } };

  it("gets no score but its Cost counts, and it starts again when the owner carries on, not by itself", async () => {
    let breaks = true;
    const { run, rows, report, runner } = await setup({ tasks: ["one", "two"], work: (request) => (breaks && request.orderId === "benchmark-one" ? brokeOff : { files: SOLVES, costUsd: 1 }) });

    const { code, printed } = await run();

    expect(code).toBe(1);
    expect(printed).toMatch(/same command again/);
    expect(runner.runs.map(({ request }) => request.orderId)).toEqual(["benchmark-one", "benchmark-two"]);
    // Only the second was scored.
    expect(runner.testRuns).toHaveLength(2);
    expect((await rows())[0]!.slice(2, 7)).toEqual(["no score", "–", "$4.00", "4m 10s", "broke off"]);
    expect(await report()).toMatch(/one, Baseline: The session broke off, which may not be its own doing: claude-code exited with code 137/);
    expect(await report()).toMatch(/## No score yet\n\n[^]*- one, Baseline: broke off\n/);

    breaks = false;
    const again = await run();
    expect(again.code).toBe(0);
    expect(planOf(again.printed)).toMatch(/one, Baseline, again: broke off/);
    expect((await rows())[0]!.slice(2, 5)).toEqual(["yes", "no", "$1.00"]);
    expect(await report()).toMatch(/Spent: \$6\.00 of/);
  });

  it("isn't solved the third time on the same task, with the reason", async () => {
    const refused: PretendWork = { costUsd: 0.5, failure: { reason: "no credit", account: { kind: "credit", message: "no credit" } } };
    const session = [brokeOff, refused, brokeOff, brokeOff];
    const world = await setup({ work: () => session.shift()! });
    await world.run();
    // Neither a refusal by Claude nor the owner's Ctrl-C is the session breaking off.
    await world.run();
    let working = false;
    const sessionWork = world.runner.sessionWork;
    world.runner.sessionWork = () => ((working = true), forever());
    await killed(world, () => working);
    world.runner.sessionWork = sessionWork;
    await world.run();
    expect((await world.rows())[0]![2]).toBe("no score");

    expect((await world.run()).code).toBe(0);

    expect((await world.rows())[0]!.slice(2, 7)).toEqual(["no", "no", "$4.00", "4m 10s", "ended early"]);
    expect(await world.report()).toMatch(/one, Baseline: The session ended early: it broke off 3 times on this task, the last time with: claude-code exited with code 137/);
    const { length } = world.runner.runs;
    await world.run();
    expect(world.runner.runs).toHaveLength(length);
  });
});

describe.concurrent("a run that couldn't start", () => {
  const noSandbox: PretendWork = { failure: { reason: "The sandbox failed to start: no space left", sandbox: true } };

  it("is tried again, from a fresh copy, and counts for nothing", async () => {
    let fails = 2;
    const { run, rows, report, records, said, runner } = await setup({ work: () => (fails-- > 0 ? noSandbox : { files: SOLVES, costUsd: 1 }) });

    const { code, printed } = await run();

    expect(code).toBe(0);
    expect(printed.match(/Trying again/g)).toHaveLength(2);
    expect(said.filter((line) => line.startsWith("slept"))).toHaveLength(2);
    expect(runner.runs).toHaveLength(3);
    expect(await rows()).toEqual([["one", "Baseline", "yes", "no", "$1.00", "4m 10s", "", "[diff](03-one-baseline.md)"]]);
    expect((await records()).map(countedUsd)).toEqual([0, 0, 1]);
    expect(await report()).toMatch(/Spent: \$1\.00 of/);
  });

  it("is reported as not run after the last try, never as not solved", async () => {
    const { run, rows, report, runner } = await setup({ tasks: ["one", "two"], work: (request) => (request.orderId === "benchmark-one" ? noSandbox : { files: SOLVES, costUsd: 1 }) });

    expect((await run()).code).toBe(1);

    expect(runner.runs.map(({ request }) => request.orderId)).toEqual(["benchmark-one", "benchmark-one", "benchmark-one", "benchmark-two"]);
    expect((await rows()).map((row) => [row[0], row[2], row[6]])).toEqual([["one", "no score", "not run"], ["two", "yes", ""]]);
    expect(await report()).toMatch(/one, Baseline: It couldn't run, which isn't the side's doing: The sandbox failed to start: no space left/);
  });

  it("isn't tried again by itself once it cost something: that takes the owner's yes", async () => {
    const { run, runner, replies } = await setup({ work: () => ({ costUsd: 4, ...noSandbox }) });
    await run();
    expect(runner.runs).toHaveLength(1);

    const broken = await setup({ changes: ({ sides }) => ({ sides: [{ ...sides[0]!, run: () => Promise.reject(new Error("a bug")) }] }) });
    await broken.run();
    expect(await broken.records()).toHaveLength(1);

    replies.next = "no";
    expect(planOf((await run()).printed)).toMatch(/one, Baseline, again: not run/);
    expect(runner.runs).toHaveLength(1);
  });

  it("has its tests run again when they couldn't, rather than the side", async () => {
    const world = await setup();
    let fails = 2;
    world.runner.testResult = () => (fails-- > 0 ? { outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true } : undefined);

    expect((await world.run()).code).toBe(0);

    expect(world.runner.runs).toHaveLength(1);
    expect((await world.rows())[0]!.slice(2, 5)).toEqual(["yes", "no", "$1.25"]);
  });
});

describe("check and run together", () => {
  it("lets a task run once check found it ready, and not once check refused it", async () => {
    const world = await setup();
    const check = () => benchmarkCommand(["check"], { print: () => {}, terminal: { isTTY: false, ask: async () => "" }, open: async () => world.benchmark, openToRun: () => Promise.reject(new Error("no")) });
    await writeFile(join(world.dataDir, "checked-tasks.json"), "not JSON");
    expect((await world.run()).printed).toMatch(/hasn't found it ready/);

    expect(await check()).toBe(0);
    expect((await world.run()).code).toBe(0);

    // Docker trouble takes nothing away; a refusal does.
    world.runner.testResult = () => ({ outcome: "failed", error: "No Docker", sandbox: true });
    await check();
    expect(await world.checked.isReady("one", taskPage(world.repo))).toBe(true);
    world.runner.testResult = () => ({ outcome: "passed" });
    await check();
    expect(await world.checked.isReady("one", taskPage(world.repo))).toBe(false);
  });
});

describe("benchmark run --pretend", () => {
  it("shows every kind of result with made-up tasks, and says none of it is real", async () => {
    const lines: string[] = [];
    const code = await benchmarkCommand(["run", "--pretend"], {
      print: (text) => void lines.push(text),
      terminal: { isTTY: true, ask: async () => "yes" },
      open: () => Promise.reject(new Error("no")),
      openToRun: async ({ pretend }) => (pretend ? openPretendBenchmark() : Promise.reject(new Error("no"))),
    });
    const printed = lines.join("\n");

    expect(code).toBe(0);
    expect(printed).toMatch(/Pretend agents on made-up tasks: .*nothing is spent/);
    expect(printed).toMatch(/none of this is a real result/);
    for (const side of ["Factory", "Factory without Reviewers"]) {
      for (const name of ["greet-by-name", "greet-loudly", "say-goodbye", "translate-the-greeting"]) expect(printed).toMatch(new RegExp(`${name} +\\| ${side} +\\| ${name === "greet-by-name" ? "yes" : "no "} `));
    }
    expect(printed).toMatch(/\| Baseline +\| 1 of 4 \| 1 [^]*\| Factory +\| 1 of 4 \| 1 [^]*\| Factory without Reviewers +\| 1 of 4 \| 1 /);
    for (const row of [/greet-by-name +\| Baseline +\| yes +\| no /, /greet-loudly +\| Baseline +\| no +\| yes /, /say-goodbye +\| Baseline +\| no +\| no /, /translate-the-greeting +\| Baseline +\| no .*at its \$15\.00 cap/]) expect(printed).toMatch(row);
  }, 180_000);
});

describe("the owner's terminal", () => {
  const streams = (isTTY: boolean) => [Object.assign(new PassThrough(), { isTTY }), Object.assign(new PassThrough(), { isTTY })] as const;

  it("gives what was typed, and nothing when the input ends", async () => {
    const [input, output] = streams(true);
    const answer = ownersTerminal(input, output).ask("Start? ");
    input.write("yes\n");
    expect(await answer).toBe("yes");

    const [closed, other] = streams(true);
    const none = ownersTerminal(closed, other).ask("Start? ");
    closed.end();
    expect(await none).toBe("");
  });

  it("is one only when both the plan can be read and the answer typed", () => {
    const [tty] = streams(true);
    const [pipe] = streams(false);
    expect([ownersTerminal(tty, tty).isTTY, ownersTerminal(pipe, tty).isTTY, ownersTerminal(tty, pipe).isTTY, ownersTerminal(new PassThrough(), new PassThrough()).isTTY]).toEqual([true, false, false, false]);
  });
});

describe("what can start a Benchmark", () => {
  it("is its command line alone: no app or package depends on it, and one npm script runs it", async () => {
    const root = new URL("../../../", import.meta.url);
    const manifests = await Promise.all(
      ["apps", "packages"].map(async (kind) => (await readdir(new URL(`${kind}/`, root))).map((name) => new URL(`${kind}/${name}/package.json`, root))),
    );
    for (const manifest of manifests.flat()) {
      const text = await readFile(manifest, "utf8").catch(() => "");
      if (!manifest.pathname.includes("/packages/benchmark/")) expect(text, manifest.pathname).not.toContain("@software-factory/benchmark");
    }
    const { scripts } = JSON.parse(await readFile(new URL("package.json", root), "utf8")) as { scripts: Record<string, string> };
    expect(Object.entries(scripts).filter(([, script]) => script.includes("benchmark"))).toEqual([["benchmark", "node packages/benchmark/src/cli.ts"]]);
  });
});
