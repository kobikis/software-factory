import { describe, expect, it } from "vitest";
import { createForeman, type FinishCheck, type ForemanEvent } from "./index.ts";
import { describeFinishCheck } from "./finish-checks.ts";
import { createFakePorts } from "./fakes/index.ts";

const REPO = "kobikis/example-app";
const RECIPE_PATH = "docs/agents/run-recipe.md";

const recipe = (test?: string) =>
  [
    "# Run Recipe",
    "",
    "## Boot",
    "",
    "`npm run dev` on port 3000",
    ...(test === undefined ? [] : ["", "## Test", "", test]),
    "",
    "## Health check",
    "",
    "`curl -f http://localhost:3000/health`",
  ].join("\n");

const WITH_TESTS = recipe("```sh\nnpm ci && npm test\n```\n\nTime limit: 12 minutes");

const PASSED: FinishCheck = { outcome: "passed", command: "npm ci && npm test" };
const FAILING: FinishCheck = { outcome: "failed", command: "npm ci && npm test", output: "FAIL checkout.test.ts\n1 failed" };

/** An Order whose Ticket's Implementer Run (run-4) is working; the Target Repo's default branch has `recipeText`. */
async function building(recipeText = WITH_TESTS, roles = ["frontend"], body = "A card form.") {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.repoHost.writeFile(REPO, RECIPE_PATH, recipeText);
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Take card payments", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Payments\n\nTake card payments.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Checkout form", body, roles, risk: "low", blockedBy: [] }];
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  const orderId = started.orderId;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticketId = order().tickets[0]!.id;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  const run = (runId: string) => order().runs.find((candidate) => candidate.id === runId)!;
  const comments = async () => (await ports.tracker.listComments(ticketId)).map((comment) => comment.body);
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticketId}`;
  return { ports, foreman, events, order, ticketId, request, run, comments, integrationBranch, branch };
}

describe("the finish check", () => {
  it("gives an Implementer Run its Target Repo's test command and time limit, from the Run Recipe on the default branch", async () => {
    const { request } = await building();

    expect(request("run-4").finishCheck).toEqual({ command: "npm ci && npm test", timeoutSeconds: 720 });
  });

  it("gives an Implementer Run the Run Recipe's failed-first command too, when it has one", async () => {
    const { request } = await building(`${WITH_TESTS}\n\n## Test (failed first)\n\n\`npm test -- --only-failures\``);

    expect(request("run-4").finishCheck).toEqual({ command: "npm ci && npm test", timeoutSeconds: 720, failedFirstCommand: "npm test -- --only-failures" });
  });

  it("gives an Implementer Run the Run Recipe's Lint command, from the default branch, apart from the test command", async () => {
    const { request } = await building(`${WITH_TESTS}\n\n## Lint\n\n\`npm run lint\`\n`);

    expect(request("run-4").finishCheck).toEqual({ command: "npm ci && npm test", timeoutSeconds: 720, lint: { command: "npm run lint", timeoutSeconds: 120 } });
  });

  it("runs the Run Recipe's generated-doc checks after the tests, so a stale generated doc keeps the Implementer working", async () => {
    const { request } = await building(`${WITH_TESTS}\n\n## Docs\n\n- docs: docs/**\n- generated: make check-openapi\n`);

    expect(request("run-4").finishCheck).toEqual({ command: "npm ci && npm test && make check-openapi", timeoutSeconds: 720 });
  });

  it("says on the Ticket and to the Reviewers when the tests passed earlier on the same files and didn't run again", async () => {
    const { ports, request, comments } = await building();
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: { ...PASSED, unchangedSince: "2026-12-04T09:41:00.000Z" } });

    await ports.agentRunner.finish("run-4", "Built the form.");

    expect(await comments()).toContainEqual(expect.stringMatching(/^Finish check passed.*npm ci && npm test.*unchanged since they passed at 09:41 UTC/s));
    expect(request("run-5").prompt).toMatch(/finish check passed.*unchanged since they passed at 09:41 UTC/is);
  });

  it("hands the Ticket's next pass the tree its tests passed on, so the hook doesn't run them again on the same tree", async () => {
    const { ports, request, run } = await building();
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: { ...PASSED, tree: "3637603947" } });
    await ports.agentRunner.finish("run-4", "Built the form.");

    await ports.agentRunner.finish("run-5", "1. The form has no labels.\n\n<verdict>changes</verdict>");

    expect(request("run-4").finishCheck?.passedTree).toBeUndefined();
    expect(run("run-4").passedTree).toEqual({ tree: "3637603947", command: "npm ci && npm test", at: "2026-12-04T10:00:00.000Z" });
    expect(request("run-6").finishCheck).toEqual({
      command: "npm ci && npm test",
      timeoutSeconds: 720,
      passedTree: { tree: "3637603947", command: "npm ci && npm test", at: "2026-12-04T10:00:00.000Z" },
    });
  });

  it("keeps when the tests first passed on a tree that a later pass didn't test again", async () => {
    const { ports, request } = await building();
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: { ...PASSED, tree: "3637603947", unchangedSince: "2026-12-04T09:41:00.000Z" } });
    await ports.agentRunner.finish("run-4", "Built the form.");

    await ports.agentRunner.finish("run-5", "1. The form has no labels.\n\n<verdict>changes</verdict>");

    expect(request("run-6").finishCheck?.passedTree?.at).toBe("2026-12-04T09:41:00.000Z");
  });

  it("checks Implementers only: PM and Reviewer Runs get no test command", async () => {
    const { ports, request } = await building();

    await ports.agentRunner.finish("run-4", "Built the form.");

    for (const runId of ["run-1", "run-2", "run-3", "run-5"]) expect(request(runId).finishCheck).toBeUndefined();
    expect(request("run-5").readOnly).toBe(true);
  });

  it("never takes the command from the Ticket's branch: a later pass still runs the default branch's", async () => {
    const { ports, request, branch, integrationBranch } = await building();
    const sha = await ports.repo.commit(REPO, branch, "Skip the tests", { [RECIPE_PATH]: recipe("`true`") }, integrationBranch);
    await ports.agentRunner.finish("run-4", "Built the form.", { branch, commits: [sha] });

    await ports.agentRunner.finish("run-5", "1. The form has no labels.\n\n<verdict>changes</verdict>");

    expect(request("run-6").readOnly).toBeUndefined();
    expect(request("run-6").finishCheck).toEqual({ command: "npm ci && npm test", timeoutSeconds: 720 });
  });

  it("gives every Implementer pass its Ticket's acceptance criteria count, which the hook checks the evidence map against", async () => {
    const body = "A card form.\n\n## Acceptance criteria\n\n- [ ] It takes a card number\n- [ ] It rejects an expired card";
    const { ports, request, branch, integrationBranch } = await building(WITH_TESTS, ["frontend"], body);
    const sha = await ports.repo.commit(REPO, branch, "Form", { "src/form.test.ts": "it('works')" }, integrationBranch);
    const map = ["```evidence-map", `1. src/form.test.ts @ ${sha}`, `2. src/form.test.ts @ ${sha}`, "```"].join("\n");
    await ports.agentRunner.finish("run-4", `Built the form.\n\n${map}`, { branch, commits: [sha] });

    await ports.agentRunner.finish("run-5", "1. The form has no labels.\n\n<verdict>changes</verdict>");

    expect(request("run-4").criteriaCount).toBe(2);
    expect(request("run-5").criteriaCount).toBeUndefined();
    expect(request("run-6").readOnly).toBeUndefined();
    expect(request("run-6").criteriaCount).toBe(2);
  });

  it("gives a Ticket without acceptance criteria a count of 0: nothing to prove", async () => {
    const { request } = await building();

    expect(request("run-4").criteriaCount).toBe(0);
  });

  it("is skipped when the Run Recipe has no Test section, and the Run and the Ticket say so", async () => {
    const { request, run, comments } = await building(recipe());

    expect(request("run-4").finishCheck).toBeUndefined();
    expect(run("run-4").finishCheck).toMatchObject({ outcome: "skipped", reason: expect.not.stringContaining("Lint") });
    expect(run("run-4").activity?.at(-1)).toMatchObject({ kind: "finishCheck", check: { outcome: "skipped" } });
    expect(await comments()).toContainEqual(expect.stringMatching(/Finish check skipped.*no Test section/s));
  });

  it("says that a Lint section didn't run either when there are no tests for it to run before", async () => {
    const { request, run } = await building(`${recipe()}\n\n## Lint\n\n\`npm run lint\`\n`);

    expect(request("run-4").finishCheck).toBeUndefined();
    expect(run("run-4").finishCheck?.reason).toMatch(/no Test section.*Its Lint section didn't run either/s);
  });

  it("records each result the runner reports as Run activity, and comments the turn's last on the Ticket", async () => {
    const { ports, run, comments, events } = await building();

    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: { ...FAILING, continuation: 1 } });
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: PASSED });

    expect(run("run-4").activity?.filter((entry) => entry.kind === "finishCheck")).toHaveLength(2);
    expect(run("run-4").finishCheck).toEqual(PASSED);
    expect(events.filter((event) => event.type === "RunProgressed")).toHaveLength(2);
    const checks = (await comments()).filter((body) => body.startsWith("Finish check"));
    expect(checks).toEqual([expect.stringMatching(/^Finish check passed.*npm ci && npm test/s)]);
  });

  it("comments a final failure with the tail of the test output", async () => {
    const { ports, comments } = await building();

    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: FAILING });

    expect(await comments()).toContainEqual(expect.stringMatching(/^Finish check failed.*FAIL checkout\.test\.ts/s));
  });

  it("tells the Reviewers how the Implementer's finish check went", async () => {
    const { ports, request } = await building();
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: PASSED });

    await ports.agentRunner.finish("run-4", "Built the form.");

    expect(request("run-5").prompt).toMatch(/finish check passed.*npm ci && npm test/is);
  });

  it("tells the Reviewers when the check was skipped", async () => {
    const { ports, request } = await building(recipe());

    await ports.agentRunner.finish("run-4", "Built the form.");

    expect(request("run-5").prompt).toMatch(/finish check skipped.*no Test section/is);
  });

  it("sends an attempt that ends with the tests still failing through the retries", async () => {
    const { ports, order, ticketId } = await building();
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: FAILING });

    await ports.agentRunner.fail("run-4", "Tests still failing after 2 continuations.");

    expect(order().tickets.find((ticket) => ticket.id === ticketId)).toMatchObject({ state: "Retrying", failures: 1 });
    expect(order().runs.find((run) => run.id === "run-4")).toMatchObject({ status: "Failed", finishCheck: FAILING });
  });
});

describe("replay of Order 0f3a6976: a `# noqa` found in the turn", () => {
  const NOQA: FinishCheck = {
    outcome: "failed",
    command: "npm ci && npm test",
    output: "Diff check: 1 finding.\n\n1. `app/main.py` line 2: a new suppression (`# noqa`).",
    foundBeforeTests: ["diffCheck"],
    continuation: 1,
  };

  it("lands the Ticket with one Implementer Run, not two, when the hook found the `# noqa` before the tests", async () => {
    const { ports, order, ticketId, branch, integrationBranch, run, comments } = await building();
    const sha = await ports.repo.commit(REPO, branch, "Add the form", { "app/main.py": "import os\nimport sys\n" }, integrationBranch);

    // The hook found the `# noqa` before the tests; the agent took it out in the same turn, and then the tests passed.
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: NOQA });
    await ports.agentRunner.progress("run-4", { kind: "finishCheck", check: PASSED });
    await ports.agentRunner.finishReviewed("run-4", "Built the form.", { branch, commits: [sha], diffCheck: { files: 1, findings: [] } });

    const implementers = order().runs.filter((candidate) => candidate.ticketId === ticketId && ports.agentRunner.runs.find((r) => r.runId === candidate.id)?.request.readOnly !== true);
    expect(implementers.map((candidate) => candidate.id)).toEqual(["run-4"]);
    expect(order().tickets.find((ticket) => ticket.id === ticketId)).toMatchObject({ state: "Done" });
    expect(run("run-4").activity?.filter((entry) => entry.kind === "finishCheck")).toHaveLength(2);
    // Only the turn's last check goes on the Ticket.
    expect((await comments()).filter((body) => body.startsWith("Finish check"))).toEqual([expect.stringMatching(/^Finish check passed/)]);
  });
});

describe("how a finish check with Lint reads on the Ticket and to the Reviewers", () => {
  it("says Lint and the tests passed", () => {
    expect(describeFinishCheck({ outcome: "passed", command: "npm test", lint: { outcome: "passed", command: "npm run lint" } })).toBe(
      "Finish check passed: Lint (`npm run lint`) and the repo's tests (`npm test`) pass.",
    );
  });

  it("names Lint as what failed, with its output, and says the tests didn't run", () => {
    const text = describeFinishCheck({ outcome: "failed", lint: { outcome: "failed", command: "npm run lint", output: "src/a.ts:1:1 no-unused-vars" } });

    expect(text).toBe(
      "Finish check failed: Lint (`npm run lint`) still fails, so the tests didn't run.\n\nThe end of Lint's output:\n\n```\nsrc/a.ts:1:1 no-unused-vars\n```",
    );
  });

  it("says when Lint ran past its time limit", () => {
    expect(describeFinishCheck({ outcome: "failed", lint: { outcome: "failed", command: "npm run lint", timedOut: true, timeLimitSeconds: 120 } })).toBe(
      "Finish check failed: Lint (`npm run lint`) still runs past its time limit of 2 minutes, so the tests didn't run.",
    );
  });

  it("names the tests as what failed after Lint passed", () => {
    expect(describeFinishCheck({ outcome: "failed", command: "npm test", output: "1 failed", lint: { outcome: "passed", command: "npm run lint" } })).toMatch(
      /^Finish check failed: Lint passed, but the repo's tests \(`npm test`\) still fail\./,
    );
  });

  it("reads a check without Lint, as older hooks report it, as before", () => {
    expect(describeFinishCheck({ outcome: "passed", command: "npm test" })).toBe("Finish check passed: the repo's tests (`npm test`) pass.");
    expect(describeFinishCheck({ outcome: "failed", command: "npm test", output: "1 failed" })).toBe(
      "Finish check failed: the repo's tests (`npm test`) still fail.\n\nThe end of the test output:\n\n```\n1 failed\n```",
    );
  });
});
