import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GitBrainStore } from "@software-factory/brain-git";
import { DEFAULT_SETTINGS, isReadinessBranch, systemClock, type AssessmentReply, type Clock, type OrderView, type RunRequest, type SupervisorModel } from "@software-factory/foreman";
import { CANNED_RETRO_LESSONS, cannedCost, CannedSupervisor, InMemoryEvidenceStore, ScriptedAgentRunner } from "@software-factory/foreman/fakes";
import { afterAll, describe, expect, it, vi } from "vitest";
import { startBrainServer } from "../brain-server.ts";
import { cannedOrderRunner } from "../host-runner.ts";
import { taskCopies } from "../task-copy.ts";
import { ADDED_FILES, exampleRepo, fakeGitHub, git, removeTempFolders, tempFolder } from "../testing.ts";
import { factory, type FactoryOptions } from "./factory.ts";
import type { OrderRunner } from "./order-leash.ts";

// Plenty of git, on a machine that may be busy.
vi.setConfig({ testTimeout: 120_000 });
afterAll(removeTempFolders);

const IMAGE = "software-factory-benchmark:0123456789ab";
const MODELS = { pm: "opus-pm", implementer: "sonnet-implementer", reviewer: "sonnet-reviewer", verifier: "opus-verifier", supervisor: "haiku-supervisor" };

/** A clock whose waits are 300 times shorter: a sandbox's 30 seconds are 0.1. Only for Orders that do no git, which would look stalled. */
const fast: Clock = { now: () => new Date(), setTimer: (ms, task) => systemClock.setTimer(ms / 300, task) };

/**
 * Canned agents on real clones, except for the Runs `takes` picks, which the
 * test plays with `taken`. `atWork` is what `whenIdle` waits for.
 */
class OrderAgents {
  readonly taken = new ScriptedAgentRunner({ runIdPrefix: "taken" });
  readonly requests: RunRequest[] = [];
  readonly stopped: string[] = [];
  takes: (request: RunRequest) => boolean = () => false;
  /** Called with each Run once it started, before the Foreman hears of it. */
  started: (runId: string, request: RunRequest) => void | Promise<void> = () => {};
  atWork: Promise<void> = Promise.resolve();
  /** The Order's Readiness check, which passes at once. The Benchmark's score runs every other test. */
  runTests: OrderRunner["runTests"] = async (request, onResult) => {
    if (!isReadinessBranch(request.testBranch)) throw new Error("Only the Benchmark's score runs tests");
    void onResult({ outcome: "passed" });
  };
  readonly runner: OrderRunner;

  constructor(clone: (targetRepo: string) => Promise<string>, evidenceStore: InMemoryEvidenceStore) {
    const canned = cannedOrderRunner(clone, () => ({ "greet.sh": "echo Hello $1\n" }), { ticketRunMs: 20, reviewRunMs: 10, evidenceStore });
    const of = (runId: string) => (runId.startsWith("taken") ? this.taken : canned);
    this.runner = {
      startRun: async (request, onEvent) => {
        this.requests.push(request);
        const handle = await (this.takes(request) ? this.taken : canned).startRun(request, onEvent);
        await this.started(handle.runId, request);
        return handle;
      },
      resumeRun: (runId, ...rest) => of(runId).resumeRun(runId, ...rest),
      continueRun: (runId, prompt) => of(runId).continueRun(runId, prompt),
      stopRun: async (runId) => {
        this.stopped.push(runId);
        await of(runId).stopRun(runId);
      },
      steerRun: (runId, guidance) => of(runId).steerRun(runId, guidance),
      holdRun: (runId) => of(runId).holdRun(runId),
      workInProgress: (runId) => of(runId).workInProgress(runId),
      reattach: () => Promise.reject(new Error("Nothing is handed back to a new Foreman")),
      stopLeftoverSandboxes: () => Promise.reject(new Error("The Benchmark stops them itself, once")),
      runTests: (request, onResult) => this.runTests(request, onResult),
      startApp: (request, onResult) => canned.startApp(request, onResult),
      whenIdle: () => this.atWork,
    };
  }
}

async function setup(changes: Partial<FactoryOptions> = {}) {
  const root = await tempFolder();
  const repo = await exampleRepo(join(root, "origin"));
  const dataDir = join(root, "benchmark");
  const copies = taskCopies({ dataDir, host: fakeGitHub({ "acme/example-app": repo.folder }), home: root });
  const evidence = new InMemoryEvidenceStore();
  const agents = new OrderAgents((targetRepo) => copies.localRepos.clone(targetRepo), evidence);
  const task = {
    id: "one",
    targetRepo: "acme/example-app",
    startingCommit: repo.startingCommit,
    realChange: repo.realChange,
    request: "Greet a visitor by the name they give.",
    hiddenTests: { command: { command: "true", timeoutSeconds: 60 }, files: {} },
    addedFiles: ADDED_FILES,
  };
  const side = factory({
    runner: agents.runner,
    supervisor: new CannedSupervisor(),
    copies,
    evidence,
    brain: { serve() {} },
    settings: { ...DEFAULT_SETTINGS, models: MODELS, assessEveryMs: 0 },
    dataDir,
    ...changes,
  });
  const copy = await copies.make(task, "starting commit");
  const spent: number[] = [];
  const run = (capUsd = 15) => side.run({ task: { id: task.id, request: task.request }, copy, image: IMAGE, capUsd, spent: (mostUsd) => void spent.push(mostUsd) });
  const folder = join(dataDir, "orders", `one-${side.name}`);
  const saved = async () => (JSON.parse(await readFile(join(folder, "foreman.json"), "utf8")) as { orders: OrderView[] }).orders[0]!;
  return { copy, side, agents, run, spent, folder, saved };
}

const isRole = (role: string) => (request: RunRequest) => request.role === role;
const isStep = (skill: string) => (request: RunRequest) => request.prompt.startsWith(`/mattpocock-skills:${skill}`);
/** Lets everything that could still start do so. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("an Order of the factory side", () => {
  it("works from grilling to its merge Gate with no one's help, and gives its Integration Branch to be scored", async () => {
    const { copy, side, agents, run, spent, saved } = await setup();
    const implementing = new Set<string>();
    let most = 0;
    agents.started = (runId, request) => {
      if (request.ticketId !== undefined && request.readOnly !== true) {
        implementing.add(request.ticketId);
        most = Math.max(most, implementing.size);
      } else if (request.ticketId !== undefined) implementing.delete(request.ticketId);
      expect(runId).toMatch(/^run-/);
    };

    const outcome = await run();

    expect(outcome).toMatchObject({ ending: { kind: "finished" }, costKnown: true });
    const order = await saved();
    expect(outcome.branch).toBe(order.integrationBranch);
    expect(await git(copy.clone, "show", `${outcome.branch}:greet.sh`)).toBe("echo Hello $1");
    // Nothing is merged, and no Retro (or test run) starts.
    for (const place of [copy.folder, copy.clone]) expect(await git(place, "rev-parse", "main")).toBe(copy.commit);
    expect(agents.requests.filter(isStep("retro"))).toEqual([]);
    const kinds = agents.requests.map((request) => (request.readOnly === true ? "review" : request.ticketId !== undefined ? "ticket" : request.role));
    expect(kinds.slice(0, 4)).toEqual(["pm", "pm", "pm", "ticket"]);
    expect(kinds.at(-1)).toBe("verifier");
    expect(most).toBe(1);

    // Given what any side is: the request, the copy and the image.
    expect(order.request).toBe("Greet a visitor by the name they give.");
    expect(agents.requests[0]!.prompt).toContain("Greet a visitor by the name they give.");
    expect(new Set(agents.requests.map(({ image, targetRepo, budgetUsd }) => `${image} ${targetRepo} ${budgetUsd}`))).toEqual(new Set([`${IMAGE} local/one 5`]));
    expect(side.models).toEqual(MODELS);

    // The run's cap, not an estimate or the owner's default for an Order.
    expect([order.costCapUsd, order.capSetByOwner]).toEqual([15, true]);
    // Every kind of Run counts.
    const total = order.runs.reduce((sum, run) => sum + (run.cost?.estimatedUsd ?? 0), 0);
    expect(outcome.costUsd).toBeCloseTo(total, 6);
    // While it worked, a Run at work counted for its whole budget.
    expect(spent[0]).toBe(5);
    expect(Math.max(...spent)).toBeGreaterThan(total + 5 - 0.2);
    expect(spent.at(-1)).toBeCloseTo(total, 6);
    expect(outcome.notes).toEqual([expect.stringMatching(/^Its Cost: PM \$0\.10, Implementers \$1\.00, .*Reviewers \$.*Lenses \$.*Verifier \$0\.10\.$/)]);
    // What its canned PM recommended is what it was told.
    expect(order.conversation.filter((message) => message.author === "Owner").map((message) => message.text)).toEqual([
      "1. Every signed-in user.\n2. No, ship it to everyone.",
      "1. An end-to-end test of the main path.",
    ]);
  });

  it("works a small Order the same way: its owner answers, approves the plan with the run's cap, and there is one PM Run", async () => {
    const { copy, agents, run, saved } = await setup();
    const ticket = { key: "T1", title: "Greet by name", body: "Greet the visitor by name.\n\n- [ ] It greets by name", roles: ["backend"], risk: "low", areas: ["api"], touches: ["greet.sh"], blockedBy: [] };
    const scenarios = ["A visitor who gives a name is greeted by it.", "A visitor who gives no name is still greeted.", "A name of two words is greeted in full."];
    const plan = [
      "That's all I need.",
      "<small-order>",
      "# Greet a visitor by name",
      "",
      "`greet.sh` greets the visitor by the name they give.",
      `\`\`\`json\n${JSON.stringify([ticket])}\n\`\`\``,
      "</small-order>",
      `<holdout-scenarios>${JSON.stringify(scenarios)}</holdout-scenarios>`,
    ].join("\n");
    agents.takes = isStep("grill-with-docs");
    agents.started = (runId, request) =>
      void (isStep("grill-with-docs")(request) && setTimeout(() => agents.taken.ask(runId, [{ question: "Is a name required?", recommendedAnswer: "No." }]), 10));
    const { resumeRun } = agents.runner;
    agents.runner.resumeRun = async (runId, ...rest) => {
      await resumeRun(runId, ...rest);
      if (runId.startsWith("taken")) setTimeout(() => agents.taken.finish(runId, plan), 10);
    };

    const outcome = await run();

    expect(outcome.ending).toEqual({ kind: "finished" });
    expect(await git(copy.clone, "show", `${outcome.branch}:greet.sh`)).toBe("echo Hello $1");
    expect(agents.taken.replies.map(({ reply }) => reply)).toEqual(["1. No."]);
    expect(agents.requests.filter(isRole("pm"))).toHaveLength(1);
    expect(agents.requests.at(-1)!.role).toBe("verifier");
    const order = await saved();
    expect(order).toMatchObject({ phase: "MergeGate", planning: "small", costCapUsd: 15, capSetByOwner: true, tickets: [{ title: ticket.title, state: "Done" }] });
  });

  it("builds all the same when its Readiness check fails, and waits for a slow one", async () => {
    const { copy, agents, run, saved } = await setup();
    const tested: string[] = [];
    agents.runTests = async (request, onResult) => {
      tested.push(request.branch);
      // Longer than the canned grilling and Ticketing take.
      setTimeout(() => void onResult({ outcome: "failed", output: "1 failed" }), tested.length === 1 ? 1_500 : 10);
    };

    const outcome = await run();

    expect(outcome).toMatchObject({ ending: { kind: "finished" }, costKnown: true });
    expect(tested).toEqual([copy.commit, copy.commit]);
    expect((await saved()).conversation.map((message) => message.text)).toContain("Building goes on without local/one passing its Readiness check, as you chose.");
  });

  it("works the same without Reviewers, but for its Reviewers and Lenses", async () => {
    const withThem = await setup();
    const without = await setup({ withoutReviewers: true });

    const outcomes = [await withThem.run(), await without.run()];

    for (const outcome of outcomes) expect(outcome).toMatchObject({ ending: { kind: "finished" }, costKnown: true });
    /** The Runs, by what they do for the Order. */
    const kinds = ({ agents }: typeof without) => agents.requests.map((request) => (request.ticketId === undefined ? request.role : request.readOnly === true ? "review" : "ticket"));
    expect(kinds(withThem)).toContain("review");
    expect(kinds(without)).toEqual(kinds(withThem).filter((kind) => kind !== "review"));
    // Its Tickets are the same, so what they call for is too: it just doesn't happen.
    const tickets = async (world: typeof without) => (await world.saved()).tickets.map(({ title, state, roles, risk }) => ({ title, state, roles, risk }));
    expect(await tickets(without)).toEqual(await tickets(withThem));
    expect((await without.saved()).tickets.flatMap((ticket) => ticket.lenses ?? [])).toEqual([]);

    const { reviewer: _none, ...models } = MODELS;
    expect([without.side.name, without.side.models]).toEqual(["factory-without-reviewers", models]);
    expect(outcomes[1]!.notes).toEqual([expect.stringMatching(/^Its Cost: PM \$0\.10, Implementers \$1\.00, Verifier \$0\.10\.$/)]);
    expect(outcomes[1]!.costUsd).toBeCloseTo(1.2, 6);
  });

  it("starts each time with an empty Brain and nothing of the Order before, and turns down what agents propose for it", async () => {
    const { agents, run, folder } = await setup();
    const lesson = CANNED_RETRO_LESSONS[1]!;
    agents.takes = isStep("to-spec");
    agents.started = (runId, request) => {
      if (!isStep("to-spec")(request)) return;
      setTimeout(async () => {
        await agents.taken.propose(runId, lesson);
        await agents.taken.finish(runId, "");
      }, 10);
    };
    const pages = async () => new GitBrainStore({ path: join(folder, "brain") }).list("");
    const first = await run();
    expect(first.notes).toContain("1 Brain change was proposed and turned down.");
    const after = await pages();
    expect(after.filter((path) => path.startsWith("lessons/"))).toEqual(["lessons/index.md"]);
    expect(after.filter((path) => path.startsWith("holdout/"))).toHaveLength(1);
    await writeFile(join(folder, "leftover"), "of the Order before");

    await run();

    expect(await pages()).toHaveLength(after.length);
    expect(await readdir(folder)).not.toContain("leftover");
  });

  it("lets agents read that Brain and no other, only while it works", async () => {
    const server = await startBrainServer();
    try {
      const { agents, run } = await setup({ brain: server });
      const ask = async (name: string, args: object, token = server.token) => {
        const response = await fetch(server.mcpUrl, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        });
        return `${response.status} ${await response.text()}`;
      };
      const heard: string[] = [];
      agents.takes = isStep("to-spec");
      agents.started = (runId, request) => {
        if (!isStep("to-spec")(request)) return;
        setTimeout(async () => {
          heard.push(await ask("read_brain_page", { path: "index.md" }), await ask("search_brain", { query: "signed-in" }), await ask("read_brain_page", { path: "index.md" }, "guessed"));
          await agents.taken.finish(runId, "");
        }, 10);
      };
      expect(await ask("read_brain_page", { path: "index.md" })).toMatch(/^503 /);

      await run();

      expect(heard[0]).toMatch(/^200 .*What the factory knows across Orders/);
      // Its own Holdout Scenarios say so, and stay hidden.
      expect(heard[1]).toMatch(/^200 (?!.*holdout\/)/);
      expect(heard[2]).toMatch(/^401 /);
      expect(await ask("read_brain_page", { path: "index.md" })).toMatch(/^503 /);
    } finally {
      await server.close();
    }
  });
});

describe("an Order that ends before its merge Gate", () => {
  it("stops at its cap, whatever is still at work", async () => {
    const { agents, run } = await setup();

    // Two grilling turns are $0.04, and the third reaches it.
    const outcome = await run(0.05);

    expect(outcome).toMatchObject({ ending: { kind: "stopped at its cap" }, costUsd: 0.06, costKnown: true });
    expect(outcome.branch).toBeUndefined();
    await aWhile();
    expect(agents.requests).toHaveLength(1);
  });

  it("ends, with the factory's last words, when it stops with nothing waiting on the owner", async () => {
    const { agents, run } = await setup();
    agents.takes = isStep("to-spec");
    agents.started = (runId, request) => void (isStep("to-spec")(request) && setTimeout(() => agents.taken.finish(runId, ""), 10));

    expect((await run()).ending).toEqual({ kind: "ended early", reason: "it stopped in Grilling with nothing waiting on the owner. The factory's last words: The PM finished without writing a spec." });
  });

  it("ends when an agent only ever asks", async () => {
    const { agents, run } = await setup();
    agents.takes = isRole("pm");
    const ask = (runId: string) => setTimeout(() => agents.taken.ask(runId, [{ question: "Are you sure?" }]), 1);
    agents.started = (runId) => void ask(runId);
    const { resumeRun } = agents.runner;
    agents.runner.resumeRun = async (runId, ...rest) => {
      await resumeRun(runId, ...rest);
      ask(runId);
    };

    expect((await run()).ending).toEqual({ kind: "ended early", reason: "One agent asked more than 20 times. Its last question: Are you sure?" });
    expect(new Set(agents.taken.replies.map(({ reply }) => reply))).toEqual(new Set(["1. No preference: use your own judgement and carry on."]));
    expect(agents.taken.state("taken-1")).toBe("Stopped");
  });

  it("ends on an item the owner has no rule for, naming it", async () => {
    const { agents, run } = await setup({ clock: fast });
    agents.takes = isRole("pm");
    agents.started = (runId) => void setTimeout(() => agents.taken.fail(runId, "claude-code exited with code 1"), 5);

    expect((await run()).ending).toEqual({ kind: "ended early", reason: expect.stringMatching(/^it stopped on Run failed: The PM Run failed while grilling: .*\(claude-code exited with code 1\)$/) });
  });

  it.each([
    ["its sandboxes don't start", (agents: OrderAgents, runId: string) => agents.taken.failSandbox(runId, "No space left"), { kind: "not run", reason: "No space left" }, 3],
    ["the gateway is down", (agents: OrderAgents, runId: string) => agents.taken.failGatewayDown(runId, "The port is taken"), { kind: "not run", reason: "The port is taken" }, 1],
    ["Claude's credit runs out", (agents: OrderAgents, runId: string) => agents.taken.refuse(runId, { kind: "credit", message: "Credit balance is too low" }), { kind: "refused by Claude", reason: "Credit balance is too low" }, 1],
    ["the plan's limit is hit", (agents: OrderAgents, runId: string) => agents.taken.fail(runId, "limit", { message: "You've hit your limit" }), { kind: "refused by Claude", reason: "You've hit your limit" }, 1],
  ])("isn't blamed when %s", async (_what, fail, ending, runs) => {
    const { agents, run } = await setup({ clock: fast });
    agents.takes = () => true;
    agents.started = (runId) => void setTimeout(() => fail(agents, runId), 5);

    expect(await run()).toMatchObject({ ending, costUsd: 0, costKnown: true });
    expect(agents.requests).toHaveLength(runs);
  });

  it("isn't blamed when a Run can't be asked for", async () => {
    const { agents, run } = await setup();
    agents.runner.startRun = () => Promise.reject(new Error("EMFILE"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await run()).ending).toEqual({ kind: "not run", reason: "A Run couldn't start: EMFILE" });
    logged.mockRestore();
  });

  it("ends at the longest time an Order may take, and only once its agents are really gone", async () => {
    const { agents, run } = await setup({ maxOrderMs: 2_000 });
    agents.takes = isRole("pm");
    let gone = () => {};
    agents.atWork = new Promise((resolve) => (gone = resolve));
    let over = false;
    const running = run().finally(() => (over = true));

    await vi.waitFor(() => expect(agents.stopped).toEqual(["taken-1"]), 30_000);
    await aWhile();
    expect(over).toBe(false);
    gone();

    expect(await running).toEqual({
      ending: { kind: "ended early", reason: "it was still at work after 2s, the longest an Order may take" },
      costUsd: 0,
      // The Run never said what it spent.
      costKnown: false,
      modelsUsed: [],
      notes: ["1 turn was cut short, by the Supervisor or by a stop, before giving a Cost. $5.00 counts for this Benchmark run: $0.00 that was reported, and $5.00 for that turn, the whole $5.00 budget of a Run."],
    });
  });

  it("says so when its last sandboxes don't stop, rather than wait for ever", async () => {
    const { agents, run } = await setup({ maxStopMs: 50 });
    agents.atWork = new Promise(() => {});

    const outcome = await run(0.01);

    expect(outcome).toMatchObject({ ending: { kind: "stopped at its cap" }, costKnown: false });
    expect(outcome.notes).toContainEqual(expect.stringMatching(/hadn't stopped after .* may have gone on spending.*docker ps/));
  });

  it("doesn't know its Cost once the Supervisor cut a turn short, however well it ended", async () => {
    const { agents, run, spent } = await setup({ settings: { ...DEFAULT_SETTINGS, models: MODELS, assessEveryMs: 20, supervisor: { graceMinutes: 0.0001 } } });
    agents.takes = (request) => request.ticketId !== undefined;
    const running = run(8);
    await vi.waitFor(() => expect(agents.taken.steers).toHaveLength(1), 60_000);

    void agents.taken.reportCost("taken-1", cannedCost(3));

    const outcome = await running;
    expect(outcome).toMatchObject({ ending: { kind: "stopped at its cap" }, costKnown: false });
    expect(outcome.notes).toContainEqual(expect.stringMatching(/^1 turn was cut short, by the Supervisor/));
    // What was reported, and the lost turn's budget.
    expect(outcome.costUsd).toBeCloseTo(3.1, 1);
    expect(spent.at(-1)).toBeCloseTo(outcome.costUsd + 5, 6);
  });

  it("stops at its cap when its cut-short turns may have reached it, and says how much of that was reported", async () => {
    const { agents, run, spent } = await setup();
    // Each try at the Ticket dies without a word of its Cost. The Foreman, which counts reported Cost only, would try a third time.
    agents.takes = (request) => request.ticketId !== undefined;
    agents.started = (runId, request) => void (request.ticketId !== undefined && setTimeout(() => agents.taken.failAs(runId, { reason: "The sandbox died", costUnknown: true }), 5));

    const outcome = await run(10);

    expect(outcome).toMatchObject({ ending: { kind: "stopped at its cap" }, costUsd: 0.1, costKnown: false });
    expect(agents.taken.runs).toHaveLength(2);
    expect(outcome.notes).toContain("2 turns were cut short, by the Supervisor or by a stop, before giving a Cost. $10.10 counts for this Benchmark run: $0.10 that was reported, and $10.00 for those turns, the whole $5.00 budget of a Run for each.");
    expect(spent.at(-1)).toBeCloseTo(10.1, 6);
  });

  it("waits for the Supervisor's last assessment, and counts it", async () => {
    let answer: (reply: AssessmentReply) => void = () => {};
    const asked: string[] = [];
    const supervisor: SupervisorModel = {
      assess(request) {
        asked.push(request.model);
        return new Promise((resolve) => (answer = resolve));
      },
    };
    const { agents, run } = await setup({ supervisor, settings: { ...DEFAULT_SETTINGS, models: MODELS, assessEveryMs: 20 }, maxOrderMs: 60_000 });
    agents.takes = (request) => request.ticketId !== undefined;
    let over = false;
    const running = run(1).finally(() => (over = true));
    await vi.waitFor(() => expect(asked).toEqual(["haiku-supervisor"]), 60_000);

    void agents.taken.reportCost("taken-1", cannedCost(1));
    await vi.waitFor(() => expect(agents.stopped).toContain("taken-1"), 30_000);
    await aWhile();
    expect(over).toBe(false);
    answer({ text: "{}", cost: cannedCost(0.03) });

    const outcome = await running;
    expect(outcome).toMatchObject({ ending: { kind: "stopped at its cap" }, costKnown: true, modelsUsed: ["haiku-supervisor"] });
    // Five PM turns, the Implementer and the assessment.
    expect(outcome.costUsd).toBeCloseTo(0.1 + 1 + 0.03, 6);
    expect(asked).toHaveLength(1);
  });
});
