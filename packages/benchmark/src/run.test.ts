import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DEFAULT_SETTINGS, type RunRequest } from "@software-factory/foreman";
import { CannedSupervisor, FakeSandboxImages, InMemoryBrainStore, InMemoryEvidenceStore } from "@software-factory/foreman/fakes";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PretendWork } from "./host-runner.ts";
import { cannedOrderRunner } from "./host-runner.ts";
import { baseline, benchmarkCommand, checkedTasks, countedUsd, factory, openPretendBenchmark, ownersTerminal, taskCopies, type RunnableBenchmark, type RunRecord } from "./index.ts";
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
  let clock = Date.parse("2026-01-31T09:15:00Z");
  runner.works = async (request) => {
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
          return answer;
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
    return Promise.all(names.map(async (name) => JSON.parse(await readFile(join(folder, name), "utf8")) as RunRecord));
  };
  return { root, repo, dataDir, copies, runner, images, brain, checked, benchmark, run, said, opened, report, rows, records };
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
    expect(plan).toMatch(/Claude: the API key in the env file/);
    expect(plan).toMatch(/up to \$30\.00: \$15\.00 for each run/);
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
    world.runner.works = async (request) => {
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

describe("the factory beside the Baseline", () => {
  it("starts from the same commit, files, image and request, and is scored and reported as the Baseline is", async () => {
    const starts: Record<string, { commit: string; image: string; request: string }> = {};
    const world = await setup({
      changes: ({ copies, dataDir, sides }) => {
        const evidence = new InMemoryEvidenceStore();
        const inAnOrder = factory({
          runner: cannedOrderRunner((targetRepo) => copies.localRepos.clone(targetRepo), () => SOLVES, { ticketRunMs: 10, reviewRunMs: 10, evidenceStore: evidence }),
          supervisor: new CannedSupervisor(),
          copies,
          evidence,
          brain: { serve() {} },
          settings: { ...DEFAULT_SETTINGS, assessEveryMs: 0 },
          dataDir,
        });
        return {
          sides: [...sides, inAnOrder].map((side) => ({
            ...side,
            run: async (request) => {
              starts[side.name] = { commit: await git(request.copy.clone, "rev-parse", "main"), image: request.image, request: request.task.request };
              return side.run(request);
            },
          })),
        };
      },
    });

    const { code, printed } = await world.run();

    expect(code).toBe(0);
    expect(starts.factory).toEqual(starts.baseline);
    expect(printed).toMatch(/up to \$30\.00: .*An Order is stopped once a Run's Cost takes it there/);
    expect((await world.rows()).map((row) => row.slice(0, 4))).toEqual([["one", "Baseline", "yes", "no"], ["one", "Factory", "yes", "no"]]);
    const text = await world.report();
    expect(text).toMatch(/\| Baseline \| 1 of 1 \| 0 +\| \$1\.25 [^]*\| Factory  \| 1 of 1 \| 0 +\| \$1\.60 /);
    expect(text).toMatch(/one, Factory: Its Cost: PM \$0\.10, Implementers \$1\.00/);
    // What was scored is its Integration Branch: every Ticket's work.
    expect(await world.brain.read(`${RESULTS}/02-one-factory.md`)).toMatch(/\+echo Hello \$1[^]*tickets\//);
  }, 120_000);
});

describe.concurrent("the report", () => {
  it("tells solved, not solved, existing tests broken and stopped at the cap apart", async () => {
    const works: Record<string, PretendWork> = {
      "benchmark-solved": { files: SOLVES, costUsd: 1.25 },
      "benchmark-not-solved": { files: { "notes.md": "I tried.\n" }, costUsd: 2 },
      "benchmark-broke": { files: { ...SOLVES, "test.sh": "echo it broke; exit 1\n" }, costUsd: 3 },
      // It had solved it, but at its cap that doesn't count.
      "benchmark-capped": { files: SOLVES, costUsd: 15.02, failure: { reason: "It reached its per-Run budget of $15.00.", budgetReached: true } },
    };
    const { run, rows, report, brain } = await setup({ tasks: ["solved", "not-solved", "broke", "capped"], work: (request) => works[request.orderId]! });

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
    expect(text).toMatch(/One run per task and side shows only big differences/);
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

  it("shows a session that broke off as not solved, with why", async () => {
    const { run, rows, report } = await setup({ work: () => ({ files: SOLVES, costUsd: 4, failure: { reason: "claude-code exited with code 137" } }) });

    await run();

    expect((await rows())[0]!.slice(2, 7)).toEqual(["no", "no", "$4.00", "4m 10s", "ended early"]);
    expect(await report()).toMatch(/one, Baseline: The session ended early: claude-code exited with code 137/);
  });

  it("says a Cost is unknown when the session was cut off before it gave one, and counts it at its cap", async () => {
    const { run, rows, report, records } = await setup({ work: () => ({ failure: { reason: "The sandbox died", costUnknown: true } }) });

    await run();

    expect((await rows())[0]![4]).toBe("unknown, up to $15.00");
    expect(await report()).toMatch(/Spent: at most \$15\.00/);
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
    image.images.failNext();
    await image.run();
    expect((await image.rows())[0]!.slice(2, 7)).toEqual(["no score", "–", "$0.00", "0s", "not run"]);
    expect(image.runner.runs).toEqual([]);

    const tests = await setup();
    tests.runner.goes = (request) => (request.test.command === HIDDEN_TEST.command ? { outcome: "failed", error: "Cannot connect to the Docker daemon.", sandbox: true } : undefined);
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
    let during: RunRecord[] = [];
    const world = await setup();
    world.runner.works = async () => {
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

    expect((await rows())[0]!.slice(2, 7)).toEqual(["no score", "–", "unknown, up to $15.00", "0s", "not run"]);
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

  it("are a new Benchmark's each time, even in the same minute", async () => {
    const { run, dataDir } = await setup();

    await run();
    await run();

    expect((await readdir(join(dataDir, "benchmarks"))).length).toBe(2);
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
    world.runner.goes = () => ({ outcome: "failed", error: "No Docker", sandbox: true });
    await check();
    expect(await world.checked.isReady("one", taskPage(world.repo))).toBe(true);
    world.runner.goes = () => ({ outcome: "passed" });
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
    for (const name of ["greet-by-name", "greet-loudly", "say-goodbye", "translate-the-greeting"]) expect(printed).toMatch(new RegExp(`${name} +\\| Factory  \\| ${name === "greet-by-name" ? "yes" : "no "} `));
    expect(printed).toMatch(/\| Baseline \| 1 of 4 \| 1 [^]*\| Factory  \| 1 of 4 \| 1 /);
    for (const row of [/greet-by-name +\| Baseline \| yes +\| no /, /greet-loudly +\| Baseline \| no +\| yes /, /say-goodbye +\| Baseline \| no +\| no /, /translate-the-greeting +\| Baseline \| no .*at its \$15\.00 cap/]) expect(printed).toMatch(row);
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
