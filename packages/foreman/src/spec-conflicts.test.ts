import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

// An Order whose Verifier finds the app doing what the approved spec says while a Holdout Scenario expects otherwise (#354).

const AGREED = "The dark theme applies only to signed-in visitors, because the choice is kept on their account.";
const SPEC = `# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.\n\n${AGREED}`;

const SCENARIOS = [
  "Any visitor at all who presses the header toggle sees every page turn dark at once.",
  "A signed-in visitor who picked dark mode still has it after reloading the page.",
  "Switching themes never loses text typed into an open contact form.",
];

const TICKET = { key: "T1", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] };

const verdict = (...entries: unknown[]) => "```json\n" + JSON.stringify(entries) + "\n```";
const passed = (scenario: string) => ({ scenario, passed: true, evidence: `${scenario} held.` });
const CONFLICT = {
  scenario: "H1",
  passed: false,
  contradicts_spec: AGREED,
  evidence: "Signed out, the toggle does nothing.",
  fix: { title: "Dark mode for signed-out visitors", body: "Signed out, the toggle does nothing. It should turn the page dark.", roles: ["frontend"] },
};
const H2_FAILED = { scenario: "H2", passed: false, evidence: "Light again after a reload.", fix: { title: "Keep the choice", body: "The choice is lost on reload." } };

/** An Order whose one Ticket landed, so its first Verifying round is under way. */
async function verifyingOrder() {
  const ports = createFakePorts({ now: new Date("2026-12-29T10:00:00Z") });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  await ports.agentRunner.finish("run-1", `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify([TICKET]) + "\n```");
  await ports.agentRunner.finishReviewed(order().tickets[0]!.runId!, "Added the toggle.");
  const verifierRun = () => ports.agentRunner.runs.find((run) => run.runId === order().holdout!.rounds.at(-1)!.runId)!;
  const judge = (...entries: unknown[]) => ports.agentRunner.finish(verifierRun().runId, verdict(...entries));
  const decide = (decision: "approve" | "reject") =>
    foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox().find((item) => item.kind === "SpecConflict")!.id, decision, from: "ui" });
  const said = () => order().conversation.map((message) => message.text);
  return { ports, foreman, order, verifierRun, judge, decide, said };
}

describe("a Holdout Scenario that contradicts the approved spec", () => {
  it("can be told apart by the Verifier, which is given the spec", async () => {
    const { verifierRun } = await verifyingOrder();

    expect(verifierRun().request.prompt).toContain(AGREED);
    expect(verifierRun().request.prompt).toContain('"contradicts_spec"');
  });

  it("goes to the owner with the point of the spec, instead of becoming a fix Ticket", async () => {
    const { foreman, order, judge, said } = await verifyingOrder();

    await judge(CONFLICT, passed("H2"), passed("H3"));

    expect(foreman.inbox()).toEqual([
      expect.objectContaining({ kind: "SpecConflict", orderId: order().id, round: 1, scenarioId: "H1", point: AGREED, evidence: "Signed out, the toggle does nothing." }),
    ]);
    expect(order().phase).toBe("Verifying");
    expect(order().tickets).toHaveLength(1);
    expect(said().at(-1)).toBe(
      "Verifying round 1: 2 of 3 Holdout Scenarios pass. 1 contradicts the approved spec, so nothing was filed for it: the Order waits for you in the Inbox.",
    );
  });

  it("is set aside when the owner keeps the spec: the Order goes on to its merge Gate, and no later Order is checked against it", async () => {
    const { ports, foreman, order, judge, decide } = await verifyingOrder();
    await judge(CONFLICT, passed("H2"), passed("H3"));

    expect(await decide("approve")).toMatchObject({ ok: true });

    expect(order().phase).toBe("MergeGate");
    expect(order().tickets).toHaveLength(1);
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    expect(gate).toMatchObject({ holdout: { passed: 2, scenarioCount: 2, setAside: 1 } });

    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(order().runs.at(-1)!.id, "Nothing to add.");
    expect(order().phase).toBe("Closed");
    const suite = await ports.brainStore.read("holdout/repos/kobikis/example-app.md");
    expect(suite).toContain(SCENARIOS[1]);
    expect(suite).not.toContain(SCENARIOS[0]);
  });

  it("becomes a fix Ticket when the owner changes the spec, which the spec's issue records", async () => {
    const { ports, order, judge, decide, verifierRun } = await verifyingOrder();
    await judge(CONFLICT, passed("H2"), passed("H3"));

    expect(await decide("reject")).toMatchObject({ ok: true });

    expect(order().phase).toBe("Building");
    const fix = order().tickets.at(-1)!;
    expect(fix).toMatchObject({ title: "Dark mode for signed-out visitors", fixesVerifyingRound: 1, state: "Running" });
    expect((await ports.tracker.getTicket(fix.id))!.body).toContain(AGREED);
    const comments = await ports.tracker.listComments(order().spec!.ticketId);
    expect(comments.map((comment) => comment.body).join("\n")).toContain(AGREED);

    await ports.agentRunner.finishReviewed(fix.runId!, "Dark for everyone.");
    expect(verifierRun().request.prompt).toMatch(/owner has since changed[^]*signed-in visitors/);
    await judge(passed("H1"), passed("H2"), passed("H3"));
    expect(order().phase).toBe("MergeGate");
  });

  it("waits for the owner before the round's other failures are built, and isn't checked again once set aside", async () => {
    const { ports, order, judge, decide, verifierRun } = await verifyingOrder();

    await judge(CONFLICT, H2_FAILED, passed("H3"));
    expect(order().phase).toBe("Verifying");
    expect(order().tickets.at(-1)).toMatchObject({ title: "Keep the choice", state: "Blocked" });

    await decide("approve");
    expect(order().phase).toBe("Building");
    await ports.agentRunner.finishReviewed(order().tickets.at(-1)!.runId!, "Kept.");

    expect(verifierRun().request.prompt).not.toContain(SCENARIOS[0]);
    expect(verifierRun().request.prompt).toContain(`H2: ${SCENARIOS[1]}`);
    await judge(passed("H2"), passed("H3"));
    expect(order().phase).toBe("MergeGate");
  });

  it("goes on to the merge Gate after a regrilling, whatever an earlier round of the same number filed", async () => {
    const { ports, foreman, order, judge, decide } = await verifyingOrder();
    await judge(passed("H1"), H2_FAILED, passed("H3"));
    await ports.agentRunner.finishReviewed(order().tickets.at(-1)!.runId!, "Kept.");
    await judge(passed("H1"), passed("H2"), passed("H3"));
    const gate = foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "reject", backTo: "Grilling", comment: "Signed-in only.", from: "ui" });
    const last = () => ports.agentRunner.runs.at(-1)!.runId;
    await ports.agentRunner.finish(last(), `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
    await ports.agentRunner.finish(last(), SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish(last(), "```json\n" + JSON.stringify([{ ...TICKET, title: "Signed-in only" }]) + "\n```");
    await ports.agentRunner.finishReviewed(order().tickets.at(-1)!.runId!, "Done.");
    expect(order().holdout!.rounds).toHaveLength(1);

    await judge(CONFLICT, passed("H2"), passed("H3"));
    await decide("approve");

    expect(order().phase).toBe("MergeGate");
  });

  it("never carries a scenario the Verifier quoted as the point to a Reviewer, the tracker or the owner's item", async () => {
    const { ports, foreman, order, judge, decide } = await verifyingOrder();

    await judge({ ...CONFLICT, contradicts_spec: `Signed-in only, not: ${SCENARIOS[0]}` }, passed("H2"), passed("H3"));
    expect(foreman.inbox()[0]).toMatchObject({ point: expect.stringContaining("[withheld]") });
    await decide("reject");
    await ports.agentRunner.finish(order().tickets.at(-1)!.runId!, "Dark for everyone.");

    const reviewer = ports.agentRunner.runs.findLast((run) => run.request.readOnly === true)!;
    expect(reviewer.request.prompt).toContain("The owner has since changed these points");
    expect(reviewer.request.prompt).not.toContain("sees every page turn dark");
    expect(JSON.stringify(await ports.tracker.listComments(order().spec!.ticketId))).not.toContain("sees every page turn dark");
  });

  it("waits for every one of several to be decided", async () => {
    const { foreman, order, judge, decide } = await verifyingOrder();
    await judge(CONFLICT, { ...CONFLICT, scenario: "H2" }, passed("H3"));
    expect(foreman.inbox()).toHaveLength(2);

    await decide("approve");
    expect(order().phase).toBe("Verifying");
    await decide("approve");
    expect(order().phase).toBe("MergeGate");
  });

  it("keeps waiting for the owner across a restart", async () => {
    const { ports, foreman, order, judge } = await verifyingOrder();
    await judge(CONFLICT, passed("H2"), passed("H3"));
    const runs = ports.agentRunner.runs.length;

    const again = createForeman(ports);
    await again.ready();

    expect(again.inbox()).toEqual(foreman.inbox());
    expect(again.orders()[0]!.phase).toBe(order().phase);
    expect(ports.agentRunner.runs).toHaveLength(runs);
  });

  it("is an ordinary failure when the Verifier doesn't name the point it contradicts", async () => {
    const { foreman, order, judge } = await verifyingOrder();

    await judge({ ...CONFLICT, contradicts_spec: true }, passed("H2"), passed("H3"));

    expect(foreman.inbox()).toEqual([]);
    expect(order().phase).toBe("Building");
    expect(order().tickets.at(-1)).toMatchObject({ fixesVerifyingRound: 1 });
  });
});

describe("the Reviewer of a Verifier's fix Ticket", () => {
  it("is given the Order's spec, and told to send back a fix that reverses it", async () => {
    const { ports, order, judge } = await verifyingOrder();
    const first = ports.agentRunner.runs.find((run) => run.request.readOnly === true)!;
    expect(first.request.prompt).not.toContain(AGREED);

    await judge(passed("H1"), H2_FAILED, passed("H3"));
    await ports.agentRunner.finish(order().tickets.at(-1)!.runId!, "Kept the choice.");

    const reviewer = ports.agentRunner.runs.findLast((run) => run.request.readOnly === true)!;
    expect(reviewer.request.ticketId).toBe(order().tickets.at(-1)!.id);
    expect(reviewer.request.prompt).toContain(AGREED);
    expect(reviewer.request.prompt).toMatch(/request changes .*reverses/i);
  });
});
