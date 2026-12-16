import { describe, expect, it, vi } from "vitest";
import { checkDiff, createForeman, DEFAULT_DIFF_CHECK_RULES, MAX_ATTEMPTS, type DiffCheckResult, type ForemanEvent } from "./index.ts";
import { CANNED_RUN_RECIPE, createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant } from "./fakes/index.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";

const REPO = "kobikis/example-app";

const SKIPPED: DiffCheckResult = {
  files: 2,
  findings: [{ rule: "skipped-test", severity: "fail", path: "src/cart.test.ts", line: 12, detail: ".skip(" }],
};
const SUPPRESSED: DiffCheckResult = {
  files: 2,
  findings: [{ rule: "suppression", severity: "fail", path: "src/cart.ts", line: 3, detail: "@ts-ignore" }],
};
const CLEAN: DiffCheckResult = { files: 2, findings: [] };

/** An Order whose one Ticket's first Implementer Run (run-4) is working. */
async function building(options: { roles?: readonly string[]; body?: string; diffCheckSection?: string } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  if (options.diffCheckSection !== undefined) {
    ports.repoHost.writeFile(REPO, ONBOARDING_FILES.runRecipe, `${CANNED_RUN_RECIPE}\n## Diff check\n\n${options.diffCheckSection}\n`);
  }
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Rework the cart", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Cart\n\nRework the cart.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const body = options.body ?? "Rework the cart. Remove `src/legacy/cart.test.ts` with the old cart.";
  const tickets = [{ key: "T1", title: "New cart", body, roles: options.roles ?? ["frontend"], risk: "low", blockedBy: [] }];
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  const orderId = started.orderId;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  const run = (runId: string) => order().runs.find((candidate) => candidate.id === runId)!;
  const comments = async () => (await ports.tracker.listComments(ticket().id)).map((comment) => comment.body);
  const reviewers = () => ports.agentRunner.runs.filter((candidate) => candidate.request.readOnly === true);
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  /** The Ticket's current Implementer pass finishes with this Diff check. */
  const finishPass = (diffCheck: DiffCheckResult, summary = "Reworked the cart.") =>
    ports.agentRunner.finish(ticket().runId!, summary, { branch, commits: [`sha-${ticket().runId}`], diffCheck });
  return { ports, foreman, events, order, ticket, request, run, comments, reviewers, integrationBranch, branch, finishPass };
}

describe("the Diff check", () => {
  it("comes with every Implementer pass: the default rules, and the test files the Ticket says to remove", async () => {
    const { request } = await building();

    expect(request("run-4").diffCheck).toEqual({ ...DEFAULT_DIFF_CHECK_RULES, removableTests: ["src/legacy/cart.test.ts"] });
    for (const runId of ["run-1", "run-2", "run-3"]) expect(request(runId).diffCheck).toBeUndefined();
  });

  it("sends a failing pass back to a new Implementer pass on the same branch, with each finding's file and line, before any Reviewer", async () => {
    const { ticket, request, run, comments, reviewers, integrationBranch, finishPass } = await building();

    await finishPass(SKIPPED);

    expect(reviewers()).toEqual([]);
    expect(run("run-4")).toMatchObject({ status: "Finished", diffCheck: SKIPPED });
    expect(ticket()).toMatchObject({ state: "Running", runId: "run-5" });
    expect(request("run-5")).toMatchObject({ role: "frontend", ticketId: ticket().id, baseBranch: integrationBranch });
    expect(request("run-5").readOnly).toBeUndefined();
    expect(request("run-5").diffCheck).toEqual(request("run-4").diffCheck);
    expect(request("run-5").prompt).toMatch(/^\/mattpocock-skills:tdd /);
    expect(request("run-5").prompt).toContain("Diff check");
    expect(request("run-5").prompt).toContain("`src/cart.test.ts` line 12: a skipped or focused test (`.skip(`).");
    expect(run("run-5").attempt).toBe(run("run-4").attempt ?? 1);
    expect(await comments()).toContainEqual(expect.stringMatching(/^Diff check: 1 finding\.\n\n1\. `src\/cart\.test\.ts` line 12/));
  });

  it("lets a clean pass reach the Reviewers, and says so on the Ticket", async () => {
    const { ticket, comments, reviewers, finishPass, run } = await building({ roles: ["frontend", "backend"] });
    await finishPass(SKIPPED);

    await finishPass(CLEAN);

    expect(run("run-5").diffCheck).toEqual(CLEAN);
    expect(ticket().state).toBe("InReview");
    expect(reviewers().map((reviewer) => reviewer.request.role).sort()).toEqual(["backend", "frontend"]);
    for (const reviewer of reviewers()) expect(reviewer.request.diffCheck).toBeUndefined();
    expect(await comments()).toContain("Diff check: clean (2 files).");
  });

  it("lets a pass with only warnings reach the Reviewers", async () => {
    const { ticket, finishPass, reviewers } = await building();

    await finishPass({ files: 1, findings: [{ rule: "file-too-long", severity: "warn", path: "src/cart.ts", detail: "612 lines; the limit is 500" }] });

    expect(ticket().state).toBe("InReview");
    expect(reviewers()).toHaveLength(1);
  });

  it("sends a pass back at most 3 times per attempt; the 4th failing check fails the attempt", async () => {
    const { ticket, reviewers, finishPass, order } = await building();
    const failing = (line: number): DiffCheckResult => ({ files: 1, findings: [{ ...SKIPPED.findings[0]!, line }] });

    for (const line of [1, 2, 3]) await finishPass(failing(line));
    expect(ticket()).toMatchObject({ state: "Running", runId: "run-7" });

    await finishPass(failing(4));

    expect(reviewers()).toEqual([]);
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
    expect(order().runs.find((candidate) => candidate.id === "run-7")).toMatchObject({
      status: "Failed",
      failure: expect.stringMatching(/Diff check still fails after 3 send-backs/),
    });
  });

  it("fails the attempt as not converging when two results in a row are the same", async () => {
    const { ticket, reviewers, finishPass, run } = await building();
    await finishPass(SKIPPED);

    await finishPass({ ...SKIPPED });

    expect(reviewers()).toEqual([]);
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
    expect(run("run-5")).toMatchObject({ status: "Failed", failure: expect.stringMatching(/not converging/) });
  });

  it("doesn't count different results, or a clean one in between, as the same", async () => {
    const { ports, ticket, finishPass, reviewers } = await building();
    await finishPass(SKIPPED);
    await finishPass(SUPPRESSED);
    expect(ticket()).toMatchObject({ state: "Running", runId: "run-6" });
    await finishPass(CLEAN);
    const reviewer = reviewers()[0]!;

    // The Reviewer sends it back; the next pass trips the same check as before, but not twice in a row.
    await ports.agentRunner.finish(reviewer.runId, "1. Rename it.\n\n<verdict>changes</verdict>");
    await finishPass(SUPPRESSED);

    expect(ticket().state).toBe("Running");
    expect(ticket().failures).toBeUndefined();
  });

  it("counts send-backs per attempt: the next attempt starts again at none", async () => {
    const { ports, ticket, finishPass } = await building();
    const failing = (line: number): DiffCheckResult => ({ files: 1, findings: [{ ...SKIPPED.findings[0]!, line }] });
    for (const line of [1, 2, 3, 4]) await finishPass(failing(line));
    expect(ticket().state).toBe("Retrying");

    await ports.clock.advance(60_000);
    expect(ticket().state).toBe("Running");
    await finishPass(failing(5));

    expect(ticket()).toMatchObject({ state: "Running", failures: 1 });
  });

  it("checks a pass the Reviewers sent back too, before they review it again", async () => {
    const { ports, ticket, finishPass, reviewers, request } = await building();
    await finishPass(CLEAN);
    await ports.agentRunner.finish(reviewers()[0]!.runId, "1. Rename it.\n\n<verdict>changes</verdict>");
    const reviewPass = ticket().runId!;
    expect(request(reviewPass).diffCheck).toBeDefined();

    await finishPass(SKIPPED);

    expect(reviewers()).toHaveLength(1);
    expect(ticket().runId).not.toBe(reviewPass);
    await finishPass(CLEAN);
    expect(reviewers()).toHaveLength(2);
    expect(ticket().state).toBe("InReview");
  });

  it("runs before the evidence map check, and a pass sent back for its evidence map is Diff-checked too", async () => {
    const body = "Rework the cart.\n\n## Acceptance criteria\n\n- [ ] Adding an item shows it in the cart.";
    const { ticket, request, comments, reviewers, finishPass } = await building({ body });

    await finishPass(SKIPPED, "Reworked the cart, no evidence map.");

    expect(ticket().runId).toBe("run-5");
    expect(request("run-5").prompt).toContain("Fix the Diff check findings on");
    expect(await comments()).not.toContainEqual(expect.stringContaining("evidence map"));

    await finishPass(CLEAN, "Fixed it, still no evidence map.");

    expect(reviewers()).toEqual([]);
    expect(ticket().runId).toBe("run-6");
    expect(request("run-6").prompt).toContain("Fix the evidence map of");
    expect(request("run-6").diffCheck).toEqual(request("run-4").diffCheck);
  });

  it("keeps its findings, and its send-back count, across a restart", async () => {
    const { ports, finishPass, order, branch } = await building();
    const failing = (line: number): DiffCheckResult => ({ files: 1, findings: [{ ...SKIPPED.findings[0]!, line }] });
    for (const line of [1, 2]) await finishPass(failing(line));

    // The factory restarts while the third pass (run-6) works on; the runner keeps it.
    const restarted = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() });
    await restarted.ready();
    const again = () => restarted.orders().find((candidate) => candidate.id === order().id)!;
    expect(again().runs.find((run) => run.id === "run-4")?.diffCheck).toEqual(failing(1));
    const finish = (runId: string, line: number) => ports.agentRunner.finish(runId, "Again.", { branch, commits: [`sha-${runId}`], diffCheck: failing(line) });

    await finish("run-6", 3);
    expect(again().tickets[0]).toMatchObject({ state: "Running", runId: "run-7" });
    await finish("run-7", 4);

    expect(again().tickets[0]).toMatchObject({ state: "Retrying", failures: 1 });
  });

  it(`gives up after ${MAX_ATTEMPTS} failed attempts like any other failure`, async () => {
    const { ports, ticket, finishPass, foreman } = await building();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // Each attempt's finding is in another file: the same one twice in a row would stop the Ticket early.
      const failing: DiffCheckResult = { files: 1, findings: [{ ...SKIPPED.findings[0]!, path: `src/attempt-${attempt}.test.ts` }] };
      await finishPass(failing);
      await finishPass(failing);
      if (attempt < MAX_ATTEMPTS) await ports.clock.advance(10 * 60_000);
    }

    expect(ticket().state).toBe("Failed");
    expect(foreman.inbox().map((item) => item.kind)).toContain("FailedTicket");
  });

  it("stops after the second attempt when both fail on the same finding", async () => {
    const { ports, ticket, finishPass, foreman } = await building();
    for (let attempt = 1; attempt <= 2; attempt++) {
      await finishPass(SKIPPED);
      await finishPass(SKIPPED);
      if (attempt < 2) await ports.clock.advance(10 * 60_000);
    }

    expect(ticket().state).toBe("Failed");
    expect(foreman.inbox().find((item) => item.kind === "FailedTicket")).toMatchObject({ repeated: { kind: "diffCheck" } });
  });
});

describe("a planted credential", () => {
  // A planted fake, assembled at run time.
  const TOKEN = ["xoxb", "4242424242", "plantedvaluexyz"].join("-");

  it("never reaches an event, the event log, the checkpoint, a Ticket comment, the Order view or the next prompt", async () => {
    const { ports, foreman, events, comments, finishPass, order, request, ticket } = await building();
    const diff = [
      "diff --git a/src/config.ts b/src/config.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/config.ts",
      "@@ -0,0 +1,1 @@",
      `+export const SLACK_TOKEN = "${TOKEN}";`,
      "",
    ].join("\n");
    const result = await checkDiff(diff, DEFAULT_DIFF_CHECK_RULES);
    expect(result.findings).toEqual([expect.objectContaining({ rule: "credential", path: "src/config.ts", line: 1 })]);

    await finishPass(result);

    const everything = JSON.stringify({
      events,
      log: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      orders: foreman.orders(),
      inbox: foreman.inbox(),
      comments: await comments(),
      prompt: request(ticket().runId!).prompt,
    });
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain("plantedvaluexyz");
    expect(everything).toContain("something shaped like a credential");
    expect(order().runs.find((run) => run.id === "run-4")?.diffCheck).toEqual(result);
  });
});

describe("the Run Recipe's Diff check settings", () => {
  const SETTINGS = ["- new file lines: 300", "- mode: warn", "- pattern no-console: /console\\.log\\(/ in src/**", "- area deps: vendor/manifest.txt"].join("\n");
  const NO_CONSOLE = { name: "no-console", regex: "console\\.log\\(", paths: ["src/**"] };
  /** A pass's diff: these lines added to an existing file. */
  const changedLines = (path: string, lines: readonly string[]) =>
    [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -4,0 +5,${lines.length} @@`, ...lines.map((line) => `+${line}`), ""].join("\n");

  it("come with every Implementer pass, read from the Target Repo's default branch, with the Ticket's removable tests", async () => {
    const { request } = await building({ diffCheckSection: SETTINGS });

    expect(request("run-4").diffCheck).toEqual({
      ...DEFAULT_DIFF_CHECK_RULES,
      maxNewFileLines: 300,
      sizeMode: "warn",
      patternMode: "warn",
      patterns: [NO_CONSOLE],
      removableTests: ["src/legacy/cart.test.ts"],
    });
  });

  it("can add a pattern that trips the check and sends the pass back, named in its findings", async () => {
    const { request, ticket, reviewers, comments, finishPass } = await building({ diffCheckSection: "- pattern no-console: /console\\.log\\(/ in src/**" });

    const result = await checkDiff(changedLines("src/cart.ts", ["const total = sum(items);", "console.log(total);"]), request("run-4").diffCheck!);
    await finishPass(result);

    expect(result.findings).toEqual([{ rule: "pattern", severity: "fail", path: "src/cart.ts", line: 6, detail: "no-console" }]);
    expect(reviewers()).toEqual([]);
    expect(ticket()).toMatchObject({ state: "Running", runId: "run-5" });
    expect(request("run-5").prompt).toContain("`src/cart.ts` line 6: a forbidden pattern (no-console).");
    expect(await comments()).toContain("Diff check: 1 finding.\n\n1. `src/cart.ts` line 6: a forbidden pattern (no-console).");
  });

  it("are the default branch's even when the Ticket's branch edits the Diff check section", async () => {
    const { ports, request, branch, ticket } = await building({ diffCheckSection: "- pattern no-console: /console\\.log\\(/ in src/**" });
    const loosened = `${CANNED_RUN_RECIPE}\n## Diff check\n\n- mode: warn\n- ignored: src/**\n- new file lines: 100000\n`;
    const sha = await ports.repo.commit(REPO, branch, "Loosen the Diff check", { [ONBOARDING_FILES.runRecipe]: loosened });
    const rulesBefore = request("run-4").diffCheck;

    await ports.agentRunner.finish(ticket().runId!, "Loosened it.", { branch, commits: [sha], diffCheck: SKIPPED });

    expect(await ports.repo.readFile(REPO, branch, ONBOARDING_FILES.runRecipe)).toBe(loosened);
    expect(request("run-5").diffCheck).toEqual(rulesBefore);
    expect(request("run-5").diffCheck).toMatchObject({ sizeMode: "fail", ignoredFiles: [], patterns: [NO_CONSOLE] });
  });

  it("fall back to the defaults when the section is malformed, and the Ticket says so with the pass's result", async () => {
    const { request, run, comments, finishPass } = await building({ diffCheckSection: "- new file lines: 300\n- mode: strict" });

    expect(request("run-4").diffCheck).toEqual({ ...DEFAULT_DIFF_CHECK_RULES, removableTests: ["src/legacy/cart.test.ts"] });
    expect(run("run-4").diffCheckProblem).toBe(
      "The Run Recipe's Diff check section couldn't be read, so the default Diff check applies: line 2: mode must be fail or warn, not “strict”.",
    );

    await finishPass(CLEAN);

    expect(await comments()).toContain(
      "Diff check: clean (2 files).\n\nThe Run Recipe's Diff check section couldn't be read, so the default Diff check applies: line 2: mode must be fail or warn, not “strict”.",
    );
  });

  it("are shown for each Target Repo the factory has Orders on, each read from its default branch", async () => {
    const { foreman } = await building({ diffCheckSection: SETTINGS });
    const other = await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo: "kobikis/another-app" });
    expect(other.ok).toBe(true);
    await foreman.execute({ type: "StartOrder", request: "Add a header", targetRepo: REPO });

    expect(await foreman.diffCheckSettings()).toEqual([
      { targetRepo: "kobikis/another-app", settings: { rules: DEFAULT_DIFF_CHECK_RULES, fromRecipe: false } },
      {
        targetRepo: REPO,
        settings: {
          fromRecipe: true,
          rules: { ...DEFAULT_DIFF_CHECK_RULES, maxNewFileLines: 300, sizeMode: "warn", patternMode: "warn", patterns: [NO_CONSOLE] },
        },
      },
    ]);
  });

  it("in the fake world, are set by a diff-check-settings… repo's Run Recipe, and malformed in a diff-check-malformed… one", async () => {
    const ports = createFakePorts();
    const foreman = createForeman(ports);
    for (const targetRepo of ["kobikis/diff-check-settings-demo", "kobikis/diff-check-malformed-demo"]) {
      expect((await foreman.execute({ type: "StartOrder", request: "Add a footer", targetRepo })).ok).toBe(true);
    }

    const [malformed, tuned] = await foreman.diffCheckSettings();

    expect(tuned!.settings.rules).toMatchObject({ maxNewFileLines: 400, patterns: [{ name: "no-console" }] });
    expect(malformed!.settings).toMatchObject({ rules: DEFAULT_DIFF_CHECK_RULES, problem: expect.stringContaining("mode must be fail or warn") });
  });

  it("fall back to the defaults when the Run Recipe can't be read, and the Ticket says so", async () => {
    const { ports, request, run, comments, finishPass } = await building({ diffCheckSection: SETTINGS });
    vi.spyOn(ports.repoHost, "readFile").mockRejectedValue(new Error("the host is down"));

    await finishPass(SKIPPED);

    expect(request("run-5").diffCheck).toEqual({ ...DEFAULT_DIFF_CHECK_RULES, removableTests: ["src/legacy/cart.test.ts"] });
    expect(run("run-5").diffCheckProblem).toBe("The Run Recipe couldn't be read, so the default Diff check applies: the host is down");
    await finishPass(CLEAN);
    expect(await comments()).toContain("Diff check: clean (2 files).\n\nThe Run Recipe couldn't be read, so the default Diff check applies: the host is down");
  });
});
