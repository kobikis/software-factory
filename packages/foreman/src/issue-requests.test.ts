import { describe, expect, it } from "vitest";
import { CHANGES_VERDICT, createForeman, type InboxItem } from "./index.ts";
import { createFakePorts, type FakePorts } from "./fakes/index.ts";

// An Implementer whose Ticket asks for follow-up issues hands them to the
// factory, which files them once the owner approves and gives it the numbers (#362).

const REPO = "kobikis/example-app";
const SCENARIOS = [
  "A visitor who switches to dark mode on the settings page still sees dark mode after a reload.",
  "A visitor whose system prefers dark colours sees the dark theme on the first visit.",
  "Switching themes never loses text typed into an open form.",
];
const TICKET = { key: "T1", title: "Write the ADR", body: "Rank three follow-ups and file them.", roles: ["backend"], blockedBy: [] };
const ISSUES = [
  { title: "Move to the new model", body: "The old one is deprecated.", labels: ["enhancement"] },
  { title: "Record straight to S3", body: "Skips a copy.\n\nSee ADR-0038.", labels: [] },
];

async function implementing(ports: FakePorts = createFakePorts({ now: new Date("2026-12-29T10:00:00Z") })) {
  const foreman = createForeman(ports);
  await foreman.ready();
  const started = await foreman.execute({ type: "StartOrder", request: "Adopt pipecat 1.19", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1", `Done.\n<holdout-scenarios>${JSON.stringify(SCENARIOS)}</holdout-scenarios>`);
  await ports.agentRunner.finish("run-2", "# Pipecat 1.19\n\nBump it.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify([TICKET]) + "\n```");
  const order = () => foreman.orders()[0]!;
  const runId = order().tickets[0]!.runId!;
  const run = () => order().runs.find((candidate) => candidate.id === runId)!;
  const item = () => foreman.inbox().find((candidate): candidate is Extract<InboxItem, { kind: "IssueRequest" }> => candidate.kind === "IssueRequest")!;
  const decide = (decision: "approve" | "reject", comment?: string) =>
    foreman.execute({ type: "ResolveInboxItem", itemId: item().id, decision, from: "ui", ...(comment !== undefined && { comment }) });
  const filed = async () => (await ports.tracker.listTickets()).filter((ticket) => !ticket.labels.some((label) => label.startsWith("order:")) && !ticket.title.startsWith("Pipecat"));
  const replies = () => ports.agentRunner.replies.filter((reply) => reply.runId === runId).map(({ reply }) => reply);
  return { ports, foreman, order, runId, run, item, decide, filed, replies };
}

describe("an Implementer's request to file issues", () => {
  it("waits for the owner with every title and text, and files nothing", async () => {
    const { ports, foreman, order, runId, run, filed } = await implementing();

    await ports.agentRunner.requestIssues(runId, ISSUES);

    expect(foreman.inbox()).toEqual([
      {
        id: expect.any(String),
        openedAt: expect.any(String),
        kind: "IssueRequest",
        title: `File 2 issues in ${REPO} for Ticket #${order().tickets[0]!.id}: Write the ADR`,
        orderId: order().id,
        ticketId: order().tickets[0]!.id,
        runId,
        targetRepo: REPO,
        issues: [
          { title: "Move to the new model", body: "The old one is deprecated.", labels: ["enhancement"] },
          { title: "Record straight to S3", body: "Skips a copy.\n\nSee ADR-0038.", labels: ["needs-triage"] },
        ],
      },
    ]);
    expect(run().status).toBe("WaitingOnOwner");
    expect(await filed()).toEqual([]);
  });

  it("files them on approval, in order, and goes on with their numbers", async () => {
    const { ports, foreman, order, runId, run, decide, filed, replies } = await implementing();
    await ports.agentRunner.requestIssues(runId, ISSUES);

    expect(await decide("approve")).toEqual({ ok: true, orderId: order().id });

    const issues = await filed();
    expect(issues.map(({ title, body, labels }) => ({ title, body, labels }))).toEqual([
      { title: "Move to the new model", body: "The old one is deprecated.", labels: ["enhancement"] },
      { title: "Record straight to S3", body: "Skips a copy.\n\nSee ADR-0038.", labels: ["needs-triage"] },
    ]);
    expect(foreman.inbox()).toEqual([]);
    expect(run().status).toBe("Running");
    const reply = replies().at(-1)!;
    for (const issue of issues) expect(reply).toContain(`#${issue.id} ${issue.title} (${issue.url})`);
    expect(order().conversation.at(-1)!.text).toBe(`Filed 2 issues in ${REPO}: ${issues.map((issue) => `#${issue.id}`).join(", ")}.`);
  });

  it("files nothing on rejection, and goes on with the owner's note", async () => {
    const { ports, foreman, runId, run, decide, filed, replies } = await implementing();
    await ports.agentRunner.requestIssues(runId, ISSUES);

    await decide("reject", "I'll file them myself next week.");

    expect(await filed()).toEqual([]);
    expect(foreman.inbox()).toEqual([]);
    expect(run().status).toBe("Running");
    expect(replies().at(-1)).toMatch(/didn't approve.*I'll file them myself next week\./s);
  });

  it("never files one twice when the tracker fails halfway and the owner approves again", async () => {
    const { ports, runId, item, decide, filed, replies } = await implementing();
    await ports.agentRunner.requestIssues(runId, ISSUES);
    const create = ports.tracker.createTicket.bind(ports.tracker);
    let calls = 0;
    ports.tracker.createTicket = async (input) => {
      calls += 1;
      if (calls === 2) throw new Error("GitHub is down");
      return create(input);
    };

    expect(await decide("approve")).toEqual({ ok: false, error: `Filed 1 of 2, then couldn't file "Record straight to S3" in ${REPO}: GitHub is down. Approve again to file the rest.` });
    expect(item()).toMatchObject({ filed: [{ title: "Move to the new model" }] });
    expect(replies()).toEqual([]);

    expect(await decide("approve")).toMatchObject({ ok: true });
    expect((await filed()).map((issue) => issue.title)).toEqual(["Move to the new model", "Record straight to S3"]);
  });

  it("notifies nobody, quotes no Holdout Scenario, and can't start work through a label", async () => {
    const { ports, runId, item } = await implementing();

    await ports.agentRunner.requestIssues(runId, [
      { title: "Ask @someone", body: `Check that a visitor who switches to dark mode on the settings page is fine.`, labels: ["ready-for-agent", "order:1", "role:backend", "holdout-fix", "bug"] },
    ]);

    const [issue] = item().issues;
    expect(issue!.title).toBe("Ask @​someone");
    expect(issue!.body).toContain("[withheld]");
    expect(issue!.labels).toEqual(["bug"]);
  });

  it("are told to the Ticket's later passes, filed or not, so none asks again", async () => {
    const { ports, order, runId, decide, filed } = await implementing();
    await ports.agentRunner.requestIssues(runId, ISSUES);
    await decide("approve");
    await ports.agentRunner.requestIssues(runId, [{ title: "A third", body: "Later.", labels: [] }]);
    await decide("reject");
    await ports.agentRunner.finish(runId, "Wrote it.");
    await ports.agentRunner.finish(ports.agentRunner.runs.at(-1)!.runId, `1. [blocking] A typo.\n\n${CHANGES_VERDICT}`);

    const again = ports.agentRunner.runs.at(-1)!;
    expect(again.runId).toBe(order().tickets[0]!.runId);
    const [first] = await filed();
    expect(again.request.prompt).toContain(`- filed as #${first!.id}: Move to the new model (${first!.url})`);
    expect(again.request.prompt).toContain("- the owner chose not to file: A third");
  });

  it.each([
    ["none", [], /no issue/],
    ["one without a title", [{ title: " ", body: "Text.", labels: [] }], /needs a title and a text/],
    ["too many", Array.from({ length: 11 }, (_, index) => ({ title: `Issue ${index}`, body: "Text.", labels: [] })), /at most 10/],
    ["one too long to show whole", [{ title: "Long", body: "word ".repeat(501), labels: [] }], /2,500 characters/],
    ["too much text together", Array.from({ length: 5 }, () => ({ title: "Long", body: "word ".repeat(450), labels: [] })), /10,000 characters/],
    ["too long a label", [{ title: "A", body: "B", labels: ["x".repeat(51)] }], /50 characters/],
    ["a credential for a label", [{ title: "A", body: "B", labels: [["ghp_", "a".repeat(36)].join("")] }], /credential/],
    ["something shaped like a credential", [{ title: "Rotate it", body: ["ghp_", "a".repeat(36)].join(""), labels: [] }], /credential/],
  ])("tells the Run at once why it won't ask the owner for %s", async (_, issues, why) => {
    const { ports, foreman, runId, run, replies } = await implementing();

    await ports.agentRunner.requestIssues(runId, issues);

    expect(foreman.inbox()).toEqual([]);
    expect(run().status).toBe("Running");
    expect(replies().at(-1)).toMatch(why);
  });

  it("keeps waiting across a restart, and is withdrawn when the Order is abandoned", async () => {
    const { ports, runId, order } = await implementing();
    await ports.agentRunner.requestIssues(runId, ISSUES);

    const again = createForeman(ports);
    await again.ready();
    expect(again.inbox()).toEqual([expect.objectContaining({ kind: "IssueRequest", runId })]);

    await again.execute({ type: "AbandonOrder", orderId: order().id, from: "ui" });
    expect(again.inbox()).toEqual([]);
  });
});
