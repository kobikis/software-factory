import { describe, expect, it } from "vitest";
import { cannedVerdict } from "./fakes/index.ts";
import { CHANGES_VERDICT, PASS_VERDICT, plannedTicketText } from "./index.ts";
import { grilling, HOLDOUTS, json, REPO, SMALL, TICKET, type Followed } from "./testing/small-orders.ts";

// Who reviews a small Order's work (ADR-0026's amendment): no Role Reviewer for
// the Ticket planned with its spec, but its Lenses, and every later Ticket in full.

const ROLES = TICKET.roles;

/** A small Order whose one Ticket's Implementer is at work. */
async function building(): Promise<Followed> {
  const context = await grilling();
  await context.finish(SMALL);
  await context.approve();
  expect(context.order()).toMatchObject({ phase: "Building", planning: "small" });
  return context;
}

/** The working Ticket's Implementer finishes, having changed this file. */
async function implement({ ports, order }: Followed, path: string): Promise<void> {
  const ticket = order().tickets.find((candidate) => candidate.state === "Running")!;
  const branch = `factory/order-${order().id.slice(0, 8)}/ticket-${ticket.id}`;
  const sha = await ports.repo.commit(REPO, branch, ticket.title, { [path]: `done by ${ticket.runId}\n` }, order().integrationBranch);
  await ports.agentRunner.finish(ticket.runId!, `Built ${ticket.title}.`, { branch, commits: [sha] });
}

/** The Roles and Lenses that judged each Ticket so far, in the order the Tickets were cut. */
const reviewers = ({ order }: Followed) => order().tickets.map((ticket) => order().runs.filter((run) => run.reviewer === true && run.ticketId === ticket.id).map((run) => run.role));

const verifierFinishes = (context: Followed, verdict = cannedVerdict(context.ports.agentRunner.runs.at(-1)!.request.prompt)) => context.finish(verdict);

describe("the review of a small Order", () => {
  it("lands its planned Ticket with no Role Reviewer, and the Verifier still checks the work", async () => {
    const context = await building();

    await implement(context, "src/header/toggle.ts");

    expect(reviewers(context)).toEqual([[]]);
    expect(context.order()).toMatchObject({ phase: "Verifying", tickets: [{ state: "Done", roles: ROLES }] });
    expect(context.ports.agentRunner.runs.at(-1)!.request.role).toBe("verifier");
    await verifierFinishes(context);
    expect(context.order().phase).toBe("MergeGate");
    // The owner hears at the Gate that no Role Reviewer read it.
    const gate = context.foreman.inbox().find((item) => item.kind === "MergeGate")!;
    expect(gate).toMatchObject({ lookHereFirst: expect.arrayContaining([{ kind: "skipped", lines: expect.arrayContaining([expect.stringContaining("no Role Reviewer read it")]) }]) });
  });

  it("still brings the security Lens when the work changed sign-in files, alone, in every round", async () => {
    const context = await building();

    await implement(context, "src/auth/session.ts");
    expect(reviewers(context)).toEqual([["security"]]);
    expect(context.order().tickets[0]!.state).toBe("InReview");

    await context.finish(`- [blocking] Anyone can sign in.\n\n${CHANGES_VERDICT}`);
    expect(context.order().tickets[0]!.state).toBe("Running");
    await implement(context, "src/auth/session.ts");
    expect(reviewers(context)).toEqual([["security", "security"]]);
    expect(context.order().phase).toBe("Building");

    await context.finish(`Fine now.\n\n${PASS_VERDICT}`);
    expect(context.order()).toMatchObject({ phase: "Verifying", tickets: [{ state: "Done" }] });
  });

  it("gives the Verifier's fix Ticket its Role Reviewers", async () => {
    const context = await building();
    await implement(context, "src/header/toggle.ts");
    const [before, , after] = cannedVerdict(context.ports.agentRunner.runs.at(-1)!.request.prompt).split(/(```json\n)/);
    const verdicts = JSON.parse(after!.replace(/\n```$/, "")) as { passed: boolean }[];
    verdicts.at(-1)!.passed = false;
    await verifierFinishes(context, `${before}${json(verdicts)}`);

    await implement(context, "src/header/fix.ts");

    const fix = context.order().tickets[1]!;
    expect(fix.state).toBe("InReview");
    expect(reviewers(context)).toEqual([[], [...fix.roles]]);
    expect(fix.roles.length).toBeGreaterThan(0);
  });

  it("gives a Ticket cut from merge Gate feedback its Role Reviewers", async () => {
    const context = await building();
    await implement(context, "src/header/toggle.ts");
    await verifierFinishes(context);
    const gate = context.foreman.inbox().find((item) => item.kind === "MergeGate")!;
    await context.foreman.execute({ type: "ResolveInboxItem", itemId: gate.id, decision: "reject", comment: "Remember the choice.", backTo: "Building", from: "ui" });
    await context.finish(json([{ ...TICKET, title: "Remember the choice" }]));

    await implement(context, "src/header/remember.ts");

    expect(reviewers(context)).toEqual([[], ROLES]);
  });

  it("is the usual one when the Order was planned in full", async () => {
    const context = await grilling();
    await context.finish(`Settled.\n\n${HOLDOUTS}`);
    await context.finish("# Dark mode toggle\n\nA toggle in the header.");
    await context.approve();
    await context.finish(json([TICKET]));

    await implement(context, "src/header/toggle.ts");

    expect(context.order().planning).toBe("full");
    expect(reviewers(context)).toEqual([ROLES]);
  });

  it("is told to the owner at the spec Gate", () => {
    expect(plannedTicketText({ roles: ["backend"], risk: "low", areas: [] }).lead).toContain("no Role Reviewer");
  });
});
