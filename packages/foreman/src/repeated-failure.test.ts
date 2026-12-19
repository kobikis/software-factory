import { describe, expect, it } from "vitest";
import { createForeman, MAX_ATTEMPTS, orderStatus } from "./index.ts";
import type { FinishCheck } from "./ports/index.ts";
import { createFakePorts } from "./fakes/index.ts";
import type { DiffCheckResult } from "./diff-check.ts";
import { failingTestIds } from "./failure-signatures.ts";

const TARGET_REPO = "kobikis/example-app";
const MINUTE = 60_000;

/** An Order building one Ticket; its first Implementer Run is working. */
async function building() {
  const ports = createFakePorts({ now: new Date("2026-12-12T10:00:00Z") });
  const foreman = createForeman(ports);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const tickets = [{ key: "T1", title: "Header toggle", body: "1. A toggle in the header.", roles: ["frontend"], blockedBy: [] }];
  await ports.agentRunner.finish("run-3", ["```json", JSON.stringify(tickets), "```"].join("\n"));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  const failedTicketItems = () => foreman.inbox().filter((item) => item.kind === "FailedTicket");
  const implementers = () => ports.agentRunner.runs.filter((run) => run.request.readOnly !== true && run.request.ticketId === ticket().id);
  /** The current attempt's Implementer ends its turn with the finish check still failing, as the runner reports it. */
  async function testsFail(output: string) {
    const runId = ticket().runId!;
    const check: FinishCheck = { outcome: "failed", command: "pytest", output };
    await ports.agentRunner.progress(runId, { kind: "finishCheck", check });
    await ports.agentRunner.fail(runId, `Tests still failing after 2 continuations: the repo's tests (\`pytest\`) fail.\n\nThe end of the test output:\n\n${output}`);
  }
  /** The next attempt starts once its backoff is over. */
  const nextAttempt = (failures: number) => ports.clock.advance(2 ** (failures - 1) * MINUTE);
  return { foreman, ports, order, ticket, branch, failedTicketItems, implementers, testsFail, nextAttempt };
}

describe("a Ticket whose attempts fail the same way twice in a row", () => {
  it("stops after the second attempt when the same tests fail, with one FailedTicket item naming them", async () => {
    const { ports, order, ticket, failedTicketItems, implementers, testsFail, nextAttempt } = await building();

    await testsFail("FAILED tests/test_theme.py::test_dark - assert 1 == 2\nFAILED tests/test_theme.py::test_light\n2 failed in 0.31s");
    await nextAttempt(1);
    await testsFail("FAILED tests/test_theme.py::test_light\nFAILED tests/test_theme.py::test_dark - assert 3 == 2\n2 failed in 0.52s");
    await ports.clock.advance(60 * MINUTE);

    expect(ticket()).toMatchObject({ state: "Failed", failures: 2 });
    expect(implementers()).toHaveLength(2);
    expect(failedTicketItems()).toHaveLength(1);
    const item = failedTicketItems()[0]!;
    expect(item).toMatchObject({
      title: `Ticket #${ticket().id} stopped: Header toggle (the same failing tests twice in a row)`,
      repeated: { kind: "tests", subject: ["tests/test_theme.py::test_dark", "tests/test_theme.py::test_light"] },
    });
    expect(order().runs.find((run) => run.id === implementers()[1]!.runId)?.failureSignature).toEqual({
      kind: "tests",
      subject: ["tests/test_theme.py::test_dark", "tests/test_theme.py::test_light"],
    });
    expect(order().conversation.at(-1)?.text).toContain("hit the same failing tests twice in a row, so a retry wouldn't help");
    const comments = await ports.tracker.listComments(ticket().id);
    expect(comments.at(-1)?.body).toContain("**The factory stopped this Ticket early.** Two attempts in a row ended with the same tests failing");
  });

  it("stops after the second attempt on the same Diff check finding, even on another line", async () => {
    const { ticket, branch, ports, failedTicketItems, implementers, nextAttempt } = await building();
    const failing = (line: number): DiffCheckResult => ({ files: 1, findings: [{ rule: "suppression", severity: "fail", path: "src/theme.ts", line, detail: "# noqa" }] });
    /** The pass comes back with the same finding twice, which fails its attempt as not converging. */
    async function attemptFailsTheDiffCheck(line: number) {
      for (let pass = 0; pass < 2; pass++) await ports.agentRunner.finish(ticket().runId!, "Done.", { branch, commits: [`sha-${ticket().runId}`], diffCheck: failing(line) });
    }

    await attemptFailsTheDiffCheck(3);
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
    await nextAttempt(1);
    const runs = implementers().length;
    await attemptFailsTheDiffCheck(9);
    await ports.clock.advance(60 * MINUTE);

    expect(ticket()).toMatchObject({ state: "Failed", failures: 2 });
    expect(implementers()).toHaveLength(runs + 1);
    expect(failedTicketItems()).toHaveLength(1);
    expect(failedTicketItems()[0]).toMatchObject({ repeated: { kind: "diffCheck", subject: ["suppression src/theme.ts"] } });
  });

  it("stops after the second attempt on the same reason", async () => {
    const { ports, ticket, failedTicketItems, implementers, nextAttempt } = await building();

    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");
    await nextAttempt(1);
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");

    expect(ticket()).toMatchObject({ state: "Failed" });
    expect(implementers()).toHaveLength(2);
    expect(failedTicketItems()[0]).toMatchObject({ repeated: { kind: "reason", subject: ["The sandbox ran out of disk."], reason: "The sandbox ran out of disk." } });
  });

  it("shows on the Order's status as waiting on you, stopped after the same failure twice in a row", async () => {
    const { foreman, ports, order, ticket, failedTicketItems, nextAttempt } = await building();
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");
    await nextAttempt(1);
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");

    const status = orderStatus(order(), foreman.inbox(), ports.clock.now());

    expect(status.waitingOnYou).toContainEqual(
      expect.objectContaining({ itemId: failedTicketItems()[0]!.id, blocks: `Ticket #${ticket().id} stopped after the same failure twice in a row` }),
    );
  });

  it("keeps all its attempts when each fails differently", async () => {
    const { ticket, failedTicketItems, implementers, testsFail, nextAttempt } = await building();

    await testsFail("FAILED tests/test_theme.py::test_dark\n1 failed");
    await nextAttempt(1);
    await testsFail("FAILED tests/test_theme.py::test_light\n1 failed");
    expect(ticket()).toMatchObject({ state: "Retrying", failures: 2 });
    await nextAttempt(2);
    await testsFail("FAILED tests/test_theme.py::test_dark\n1 failed");

    expect(ticket()).toMatchObject({ state: "Failed", failures: MAX_ATTEMPTS });
    expect(implementers()).toHaveLength(MAX_ATTEMPTS);
    expect(failedTicketItems()).toHaveLength(1);
    expect(failedTicketItems()[0]!.title).toContain(`(failed ${MAX_ATTEMPTS} times)`);
    expect(failedTicketItems()[0]).not.toHaveProperty("repeated");
  });

  it("gets a fresh round of attempts from Retry anyway: one more identical failure doesn't stop it", async () => {
    const { foreman, ports, ticket, failedTicketItems, implementers, nextAttempt } = await building();
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");
    await nextAttempt(1);
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: failedTicketItems()[0]!.id, decision: "approve", from: "ui" });
    expect(result.ok).toBe(true);
    expect(implementers()).toHaveLength(3);
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");

    expect(ticket()).toMatchObject({ state: "Retrying", failures: 1 });
  });

  it("refuses Resolve the conflict on an item that didn't stop on a conflict", async () => {
    const { foreman, ports, ticket, failedTicketItems, implementers, nextAttempt } = await building();
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");
    await nextAttempt(1);
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");

    const result = await foreman.execute({ type: "ResolveConflict", itemId: failedTicketItems()[0]!.id, from: "ui" });

    expect(result).toMatchObject({ ok: false });
    expect(failedTicketItems()).toHaveLength(1);
    expect(implementers()).toHaveLength(2);
  });

  it("takes Resolve the conflict only as its own decision, and never from Telegram", async () => {
    const { foreman, ports, ticket, failedTicketItems, nextAttempt } = await building();
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");
    await nextAttempt(1);
    await ports.agentRunner.fail(ticket().runId!, "The sandbox ran out of disk.");
    const itemId = failedTicketItems()[0]!.id;

    expect(await foreman.execute({ type: "ResolveConflict", itemId, from: "telegram" as never })).toMatchObject({ ok: false });
    expect(await foreman.execute({ type: "ResolveConflict", itemId, from: "fax" as never })).toEqual({ ok: false, error: "A decision must say which Surface it came from." });
    expect(failedTicketItems()).toHaveLength(1);
  });
});

describe("the failing test ids a finish check's output names", () => {
  it("reads pytest, Vitest, Jest, Go, Cargo and RSpec output, sorted and each once", () => {
    const output = [
      "FAILED tests/test_theme.py::test_dark - AssertionError: assert 1 == 2",
      "ERROR tests/test_db.py::test_migrate",
      "\u001b[31m FAIL \u001b[39m src/theme.test.ts > toggle > switches to dark",
      "FAIL src/store.test.ts",
      "--- FAIL: TestToggle (0.00s)",
      "test theme::tests::dark ... FAILED",
      "rspec ./spec/theme_spec.rb:12 # Theme toggles",
      "FAILED tests/test_theme.py::test_dark - AssertionError: again",
      "2 failed, 10 passed in 0.31s",
    ].join("\n");

    expect(failingTestIds(output)).toEqual([
      "./spec/theme_spec.rb:12",
      "TestToggle",
      "src/store.test.ts",
      "src/theme.test.ts > toggle > switches to dark",
      "tests/test_db.py::test_migrate",
      "tests/test_theme.py::test_dark",
      "theme::tests::dark",
    ]);
  });

  it("names none in output it doesn't recognise, so the reason text is the signature", () => {
    expect(failingTestIds("make: *** [test] Error 1")).toEqual([]);
  });
});
