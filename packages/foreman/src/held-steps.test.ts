import { describe, expect, it } from "vitest";
import { createForeman, type Cost, type DiffCheckResult, type ForemanOptions } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant } from "./fakes/index.ts";

// A send-back or Reviewer the Order cap held waits in memory; the Ticket's
// latest Run is Finished and nothing has started since. After a restart the
// Foreman takes that step again, so it starts once the cap allows.

const REPO = "kobikis/example-app";
/** Only the Order cap holds Runs here: no Run reaches its own budget. */
const OPTIONS: ForemanOptions = { settings: { runBudgetUsd: 1000, orderCapUsd: 20 } };
const SKIPPED: DiffCheckResult = { files: 1, findings: [{ rule: "skipped-test", severity: "fail", path: "src/cart.test.ts", line: 12, detail: ".skip(" }] };
const CLEAN: DiffCheckResult = { files: 1, findings: [] };
const proven = (sha: string) => `Reworked the cart.\n\n\`\`\`evidence-map\n1. src/cart.ts @ ${sha}\n\`\`\``;

function usd(estimatedUsd: number): Cost {
  return { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd };
}

/** An Order whose one Ticket's first Implementer Run (run-4) is working, with an acceptance criterion when `criteria`. */
async function building(options: { readonly criteria?: boolean; readonly roles?: readonly string[] } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  let foreman = createForeman(ports, OPTIONS);
  const started = await foreman.execute({ type: "StartOrder", request: "Rework the cart", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Cart\n\nRework the cart.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const body = options.criteria === true ? "Rework the cart.\n\n## Acceptance criteria\n\n- [ ] Adding an item shows it in the cart." : "Rework the cart.";
  const tickets = [{ key: "T1", title: "New cart", body, roles: options.roles ?? ["frontend"], risk: "low", blockedBy: [] }];
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  const orderId = started.orderId;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)?.request;
  const comments = async () => (await ports.tracker.listComments(ticket().id)).map((comment) => comment.body);
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  const sha = await ports.repo.commit(REPO, branch, "Rework the cart", { "src/cart.ts": "cart" }, integrationBranch);
  /** The Ticket's current Implementer pass finishes with this Diff check. */
  const finishPass = (diffCheck: DiffCheckResult, summary = "Reworked the cart.") => ports.agentRunner.finish(ticket().runId!, summary, { branch, commits: [sha], diffCheck });
  /** The Order reaches its $20 cap, so its next Runs wait. */
  const hold = () => ports.agentRunner.reportCost(ticket().runId!, usd(20));
  /** The factory restarts from its checkpoint; the runner keeps its Runs. */
  const restart = async () => {
    foreman = createForeman({ ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() }, OPTIONS);
    await foreman.ready();
  };
  const raiseCap = () => foreman.execute({ type: "SetOrderCap", orderId, capUsd: 100, from: "ui" });
  const runIds = () => ports.agentRunner.runs.map((run) => run.runId);
  return { ports, order, ticket, request, comments, finishPass, hold, restart, raiseCap, runIds, sha, integrationBranch };
}

describe("a step the Order cap held, across a restart", () => {
  it("starts a held conflict pass once the cap is raised, when the Integration Branch moved during review", async () => {
    const { ports, ticket, request, finishPass, restart, raiseCap, runIds, integrationBranch } = await building();
    await finishPass(CLEAN);
    const reviewers = ports.agentRunner.runs.filter((run) => run.request.readOnly === true).map((run) => run.runId);
    await ports.repo.commit(REPO, integrationBranch, "Another Ticket's cart", { "src/cart.ts": "another cart" }, integrationBranch);
    await ports.agentRunner.reportCost(reviewers[0]!, usd(20));
    await ports.agentRunner.passReviews(ticket().id);
    expect(ticket().conflict).toEqual({ paths: ["src/cart.ts"], implementerRunId: "run-4" });
    const before = runIds();

    await restart();
    expect(runIds()).toEqual(before);
    await raiseCap();

    const passId = ticket().runId!;
    expect(runIds()).toEqual([...before, passId]);
    expect(ticket()).toMatchObject({ state: "Running" });
    expect(ticket().conflict).toBeUndefined();
    expect(request(passId)?.mergeAtStart).toBe(integrationBranch);
    expect(request(passId)?.prompt).toContain("- src/cart.ts");
  });

  it("starts a held Diff check send-back once the cap is raised", async () => {
    const { ticket, request, comments, finishPass, hold, restart, raiseCap, runIds } = await building();
    await hold();
    await finishPass(SKIPPED);
    expect(runIds()).not.toContain("run-5");

    await restart();
    expect(ticket()).toMatchObject({ state: "Running", runId: "run-4" });
    expect(runIds()).not.toContain("run-5");
    await raiseCap();

    expect(ticket()).toMatchObject({ state: "Running", runId: "run-5" });
    expect(request("run-5")?.prompt).toContain("`src/cart.test.ts` line 12: a skipped or focused test (`.skip(`).");
    expect(request("run-5")?.diffCheck).toEqual(request("run-4")?.diffCheck);
    expect((await comments()).filter((body) => body.startsWith("Diff check:"))).toHaveLength(1);
  });

  it("starts a held evidence map send-back once the cap is raised", async () => {
    const { ticket, request, comments, finishPass, hold, restart, raiseCap } = await building({ criteria: true });
    await hold();
    await finishPass(CLEAN, "Reworked the cart, no evidence map.");

    await restart();
    await raiseCap();

    expect(ticket()).toMatchObject({ state: "Running", runId: "run-5" });
    expect(request("run-5")?.prompt).toContain("Fix the evidence map of");
    expect((await comments()).filter((body) => body.startsWith("The evidence map doesn't hold up"))).toHaveLength(1);
  });

  it("starts a round's held Reviewers once the cap is raised", async () => {
    const { ticket, request, finishPass, hold, restart, raiseCap, sha } = await building({ criteria: true });
    await hold();
    await finishPass(CLEAN, proven(sha));
    expect(ticket().state).toBe("InReview");

    await restart();
    await raiseCap();

    expect(ticket().state).toBe("InReview");
    expect(request("run-5")).toMatchObject({ role: "frontend", readOnly: true });
    expect(ticket().evidenceMap).toBeDefined();
  });

  it("starts a held review send-back once the cap is raised", async () => {
    const { ports, ticket, request, finishPass, restart, raiseCap } = await building();
    await finishPass(CLEAN);
    await ports.agentRunner.reportCost("run-5", usd(20));
    await ports.agentRunner.finish("run-5", "1. [blocking] Rename the cart.\n\n<verdict>changes</verdict>");
    expect(ticket()).toMatchObject({ state: "InReview" });

    await restart();
    await raiseCap();

    expect(ticket()).toMatchObject({ state: "Running", runId: "run-6" });
    expect(request("run-6")?.prompt).toContain("Rename the cart.");
    expect(request("run-6")?.readOnly).toBeUndefined();
  });

  it("asks a contradicted Reviewer again, held, once the cap is raised", async () => {
    const { ports, ticket, request, finishPass, restart, raiseCap } = await building();
    await finishPass(CLEAN);
    await ports.agentRunner.reportCost("run-5", usd(20));
    await ports.agentRunner.finish("run-5", "This needs more work.\n\n<verdict>changes</verdict>");

    await restart();
    await raiseCap();

    expect(ticket().state).toBe("InReview");
    expect(request("run-6")).toMatchObject({ role: "frontend", readOnly: true });
    expect(request("run-6")?.prompt).toContain("Your verdict last time contradicted your findings: it requested changes without a blocking finding.");
  });
});
