import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type SecretTier } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const REPO = "kobikis/example-app";
const SPEC = "# Payments page\n\nTake card payments.";

const RECIPE = [
  "# Run Recipe",
  "",
  "## Boot",
  "",
  "- `npm run dev` on port 3000",
  "",
  "## Required secrets",
  "",
  "- `DATABASE_URL`: Postgres. Dev value: the docker compose database.",
  "- `STRIPE_API_KEY`: Stripe. Dev value: a test-mode key.",
  "",
  "## Health check",
  "",
  "- `curl -f http://localhost:3000/health`",
].join("\n");

/** Distinctive values, so a leak anywhere is easy to spot. */
const VALUES: Record<SecretTier, Record<string, string>> = {
  dev: { DATABASE_URL: "postgres://dev-only@localhost/app", STRIPE_API_KEY: "sk_test_dev_51xyz" },
  production: { DATABASE_URL: "postgres://PROD-SECRET@db.internal/app", STRIPE_API_KEY: "sk_live_PROD_SECRET_99" },
};

/** A Foreman whose Target Repo declares two secrets, with both tiers in the secret store. */
function factory(options: { tickets?: unknown[]; dev?: Record<string, string> } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.repoHost.writeFile(REPO, "docs/agents/run-recipe.md", RECIPE);
  const stored = { dev: options.dev ?? VALUES.dev, production: VALUES.production };
  for (const tier of ["dev", "production"] as const) {
    for (const [name, value] of Object.entries(stored[tier])) ports.secretStore.set({ targetRepo: REPO, name, tier }, value);
  }
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const tickets = options.tickets ?? [
    { key: "T1", title: "Checkout form", body: "A card form.", roles: ["frontend"], risk: "low", blockedBy: [] },
  ];

  /** Grills, approves the spec and cuts the Tickets, so the first Ticket Run is working. */
  async function building(grillingEnd?: string) {
    const started = await foreman.execute({ type: "StartOrder", request: "Take card payments", targetRepo: REPO });
    if (!started.ok) throw new Error(started.error);
    await ports.agentRunner.finish("run-1", grillingEnd);
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
    return started.orderId;
  }
  const order = (id: string) => foreman.orders().find((candidate) => candidate.id === id)!;
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  return { ports, foreman, events, building, order, request };
}

describe("secrets per Run", () => {
  it("gives an Implementer Run the dev values of its Target Repo's Run Recipe secrets, and no production value", async () => {
    const { ports, building, request } = factory();

    await building();

    expect(request("run-4")).toMatchObject({ role: "frontend", ticketId: "2", secrets: VALUES.dev });
    expect(ports.secretStore.reads.filter((ref) => ref.tier === "production")).toEqual([]);
  });

  it("gives PM Runs no secrets: they don't boot the app", async () => {
    const { building, request } = factory();

    await building();

    for (const runId of ["run-1", "run-2", "run-3"]) expect(request(runId).secrets).toBeUndefined();
  });

  it("starts the Run without a dev value the secret store lacks, and tells the owner which one", async () => {
    const { building, request, order } = factory({ dev: { DATABASE_URL: VALUES.dev.DATABASE_URL! } });

    const orderId = await building();

    expect(request("run-4").secrets).toEqual({ DATABASE_URL: VALUES.dev.DATABASE_URL });
    expect(order(orderId).conversation.map((message) => message.text)).toContainEqual(
      expect.stringMatching(/secret store has no dev value for STRIPE_API_KEY.*starts without it/i),
    );
  });

  it("gives a later Implementer pass the dev values too, but a read-only Reviewer Run none", async () => {
    const { ports, building, request } = factory();
    await building();

    await ports.agentRunner.finish("run-4", "Built the form.");
    const reviewer = ports.agentRunner.runs.find((run) => run.request.readOnly === true)!;
    expect(reviewer.request.secrets).toBeUndefined();
    expect(JSON.stringify(reviewer.request)).not.toContain(VALUES.dev.DATABASE_URL);

    await ports.agentRunner.finish(reviewer.runId, "1. Validate the card number.\n\n<verdict>changes</verdict>");
    const pass = ports.agentRunner.runs.at(-1)!;
    expect(pass.request).toMatchObject({ ticketId: "2", secrets: VALUES.dev });
    expect(pass.request.readOnly).toBeUndefined();
    expect(request(pass.runId).secrets).toEqual(VALUES.dev);
  });

  it("gives the Verifier Run the dev values, like an Implementer", async () => {
    const { ports, building } = factory();
    const scenarios = [
      "A visitor pays with a test card and sees a receipt.",
      "A declined card shows why, and nothing is charged.",
      "Reloading the receipt page shows the same receipt.",
    ];
    await building(`Done.\n<holdout-scenarios>${JSON.stringify(scenarios)}</holdout-scenarios>`);

    await ports.agentRunner.finishReviewed("run-4", "Built the form.");

    const verifier = ports.agentRunner.runs.at(-1)!;
    expect(verifier.request).toMatchObject({ role: "verifier", secrets: VALUES.dev });
    expect(ports.secretStore.reads.filter((ref) => ref.tier === "production")).toEqual([]);
  });

  it("gives Runs no secrets when the Run Recipe requires none", async () => {
    const { ports, building, request } = factory();
    ports.repoHost.writeFile(REPO, "docs/agents/run-recipe.md", "# Run Recipe\n\n## Required secrets\n\nNone.\n");

    await building();

    expect(request("run-4").secrets).toBeUndefined();
  });
});

const DEVOPS_TICKETS = [
  { key: "T1", title: "Rotate the Stripe webhook", body: "Point it at the new URL.", roles: ["devops"], blockedBy: [] },
];
const REASON = "The webhook lives in the live Stripe account; test mode can't reach it.";

/** An Order whose one Ticket is devops work, with its Run (run-4) working. */
async function devopsRunning() {
  const context = factory({ tickets: DEVOPS_TICKETS });
  const orderId = await context.building();
  const credentialRequests = () => context.foreman.inbox().filter((item) => item.kind === "CredentialRequest");
  const run = () => context.order(orderId).runs.find((candidate) => candidate.id === "run-4")!;
  const productionReads = () => context.ports.secretStore.reads.filter((ref) => ref.tier === "production");
  return { ...context, orderId, credentialRequests, run, productionReads };
}

describe("a devops Run's request for real credentials", () => {
  it("opens an Inbox item naming the secrets and why, and the Run waits with no production value read", async () => {
    const { ports, foreman, events, orderId, run, productionReads } = await devopsRunning();

    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], REASON);

    expect(foreman.inbox()).toEqual([
      {
        id: expect.any(String),
        kind: "CredentialRequest",
        openedAt: "2026-12-04T10:00:00.000Z",
        title: "Grant real credentials (STRIPE_API_KEY) to the DEVOPS Run on Ticket #2: Rotate the Stripe webhook",
        orderId,
        runId: "run-4",
        ticketId: "2",
        targetRepo: REPO,
        secrets: ["STRIPE_API_KEY"],
        reason: REASON,
      },
    ]);
    expect(run().status).toBe("WaitingOnOwner");
    expect(productionReads()).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "InboxItemOpened", item: { kind: "CredentialRequest" } });
  });

  it("on approval resumes the Run with the production values, for that one turn", async () => {
    const { ports, foreman, credentialRequests, run } = await devopsRunning();
    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], REASON);

    const result = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: credentialRequests()[0]!.id,
      decision: "approve",
      from: "slack",
    });

    expect(result).toMatchObject({ ok: true });
    expect(ports.agentRunner.turnSecrets).toEqual([
      { runId: "run-4", secrets: { STRIPE_API_KEY: VALUES.production.STRIPE_API_KEY } },
    ]);
    expect(ports.agentRunner.replies.at(-1)?.reply).toMatch(/approved.*STRIPE_API_KEY.*this turn only/is);
    expect(run().status).toBe("Running");
    expect(credentialRequests()).toEqual([]);
  });

  it("asks the owner again every time: an approval is never a standing grant", async () => {
    const { ports, foreman, credentialRequests } = await devopsRunning();
    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], REASON);
    await foreman.execute({ type: "ResolveInboxItem", itemId: credentialRequests()[0]!.id, decision: "approve", from: "ui" });

    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], "One more call to finish the rotation.");

    expect(credentialRequests()).toHaveLength(1);
    expect(ports.agentRunner.state("run-4")).toBe("WaitingOnOwner");
    expect(ports.agentRunner.turnSecrets).toHaveLength(1);
  });

  it("on denial hands the Ticket to the owner instead of retrying it, since the owner already said no", async () => {
    const { ports, foreman, credentialRequests, order, orderId } = await devopsRunning();
    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], REASON);

    await foreman.execute({ type: "ResolveInboxItem", itemId: credentialRequests()[0]!.id, decision: "reject", from: "slack" });
    await ports.clock.advance(60 * 60_000);

    expect(order(orderId).tickets[0]).toMatchObject({ state: "Failed" });
    expect(ports.agentRunner.runs).toHaveLength(4);
    expect(foreman.inbox()).toEqual([expect.objectContaining({ kind: "FailedTicket", ticketId: "2" })]);
    expect(order(orderId).conversation.map((message) => message.text)).toContainEqual(
      expect.stringMatching(/The owner denied real credentials \(STRIPE_API_KEY\)\..*isn't retried/),
    );
  });

  it("on denial fails the Run cleanly: it stops, its Ticket fails, and the owner's reason is recorded", async () => {
    const { ports, foreman, credentialRequests, run, order, orderId, productionReads } = await devopsRunning();
    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], REASON);

    const result = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: credentialRequests()[0]!.id,
      decision: "reject",
      comment: "Do it by hand next week.",
      from: "ui",
    });

    expect(result).toMatchObject({ ok: true });
    expect(run().status).toBe("Failed");
    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(order(orderId).tickets[0]?.state).toBe("Failed");
    expect(order(orderId).conversation.map((message) => message.text)).toContainEqual(
      expect.stringContaining("The owner denied real credentials (STRIPE_API_KEY): Do it by hand next week."),
    );
    expect(ports.agentRunner.turnSecrets).toEqual([]);
    expect(productionReads()).toEqual([]);
  });

  it("keeps the request open when the secret store has no production value, so the owner can add one and approve again", async () => {
    const { ports, foreman, credentialRequests, run } = await devopsRunning();
    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY", "DATABASE_URL"], REASON);
    // The owner has only the Stripe key in the store so far.
    ports.secretStore.set({ targetRepo: REPO, name: "DATABASE_URL", tier: "production" }, "");

    const refused = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: credentialRequests()[0]!.id,
      decision: "approve",
      from: "ui",
    });

    expect(refused).toEqual({ ok: false, error: expect.stringMatching(/no production value for DATABASE_URL/) });
    expect(credentialRequests()).toHaveLength(1);
    expect(run().status).toBe("WaitingOnOwner");
    expect(ports.agentRunner.turnSecrets).toEqual([]);

    ports.secretStore.set({ targetRepo: REPO, name: "DATABASE_URL", tier: "production" }, VALUES.production.DATABASE_URL!);
    const approved = await foreman.execute({
      type: "ResolveInboxItem",
      itemId: credentialRequests()[0]!.id,
      decision: "approve",
      from: "ui",
    });

    expect(approved).toMatchObject({ ok: true });
    expect(ports.agentRunner.turnSecrets).toEqual([{ runId: "run-4", secrets: VALUES.production }]);
  });

  it("fails a request for a secret the Run Recipe doesn't declare, without asking the owner", async () => {
    const { ports, foreman, run, order, orderId, productionReads } = await devopsRunning();

    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY", "AWS_ROOT_KEY"], REASON);

    expect(foreman.inbox().map((item) => item.kind)).toEqual(["FailedTicket"]);
    expect(run().status).toBe("Failed");
    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(order(orderId).conversation.at(-1)?.text).toMatch(/AWS_ROOT_KEY.*not.*Required secrets/);
    expect(productionReads()).toEqual([]);
  });

  it("fails an Implementer Run of any other Role that asks: it only ever gets dev and test values", async () => {
    const { ports, foreman, building, order } = factory();
    const orderId = await building();

    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], REASON);

    expect(foreman.inbox().map((item) => item.kind)).toEqual(["FailedTicket"]);
    expect(order(orderId).runs.find((candidate) => candidate.id === "run-4")?.status).toBe("Failed");
    expect(ports.agentRunner.state("run-4")).toBe("Stopped");
    expect(order(orderId).conversation.at(-1)?.text).toMatch(/only a devops Run may ask for real credentials/i);
    expect(ports.secretStore.reads.filter((ref) => ref.tier === "production")).toEqual([]);
  });

  it("fails a devops Reviewer Run that asks, without asking the owner: Reviewers get no secrets at all", async () => {
    const { ports, foreman, order, orderId, productionReads } = await devopsRunning();
    await ports.agentRunner.finish("run-4", "Rotated it.");
    const reviewer = ports.agentRunner.runs.find((run) => run.request.readOnly === true)!;
    expect(reviewer.request).toMatchObject({ role: "devops" });

    await ports.agentRunner.requestCredentials(reviewer.runId, ["STRIPE_API_KEY"], REASON);

    expect(foreman.inbox().map((item) => item.kind)).toEqual(["FailedTicket"]);
    expect(order(orderId).runs.find((candidate) => candidate.id === reviewer.runId)?.status).toBe("Failed");
    expect(ports.agentRunner.state(reviewer.runId)).toBe("Stopped");
    expect(order(orderId).conversation.at(-1)?.text).toMatch(/read-only Reviewer Run gets no secrets/);
    expect(productionReads()).toEqual([]);
  });

  it("doesn't refuse or hand over a devops Run that hit the plan limit: its Ticket starts over after the reset", async () => {
    const { ports, foreman, order, orderId, productionReads } = await devopsRunning();

    await ports.agentRunner.fail("run-4", "You've hit your session limit", { message: "You've hit your session limit" });

    expect(foreman.inbox().map((item) => item.kind)).toEqual(["PlanLimit"]);
    const ticket = order(orderId).tickets[0]!;
    expect(ticket.state).toBe("Ready");
    expect(ticket.failures).toBeUndefined();
    expect(productionReads()).toEqual([]);
  });

  it("is withdrawn when its Order is abandoned", async () => {
    const { ports, foreman, credentialRequests, orderId, events } = await devopsRunning();
    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY"], REASON);

    await foreman.execute({ type: "AbandonOrder", orderId, from: "ui" });

    expect(credentialRequests()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ kind: "CredentialRequest", resolution: expect.objectContaining({ outcome: "Withdrawn" }) }) }),
    );
  });
});

describe("secret values", () => {
  it("never reach an event, the event log, the checkpoint, the Brain or the tracker, whichever way a request goes", async () => {
    const { ports, foreman, events, credentialRequests } = await devopsRunning();
    await ports.agentRunner.requestCredentials("run-4", ["STRIPE_API_KEY", "DATABASE_URL"], REASON);
    await foreman.execute({ type: "ResolveInboxItem", itemId: credentialRequests()[0]!.id, decision: "approve", from: "ui" });
    await ports.agentRunner.requestCredentials("run-4", ["DATABASE_URL"], REASON);
    await foreman.execute({
      type: "ResolveInboxItem",
      itemId: credentialRequests()[0]!.id,
      decision: "reject",
      comment: "Not today.",
      from: "slack",
    });

    const tickets = await ports.tracker.listTickets();
    const comments = await Promise.all(tickets.map((ticket) => ports.tracker.listComments(ticket.id)));
    const everything = JSON.stringify({
      events,
      log: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      orders: foreman.orders(),
      inbox: foreman.inbox(),
      brain: ports.brainStore.commits,
      tickets,
      comments,
    });
    for (const value of [...Object.values(VALUES.dev), ...Object.values(VALUES.production)]) {
      expect(everything).not.toContain(value);
    }
    expect(ports.stateStore.text).toContain("run-4");
    // The values did go where they belong: into the Runs.
    expect(ports.agentRunner.runs.find((run) => run.runId === "run-4")?.request.secrets).toEqual(VALUES.dev);
    expect(ports.agentRunner.turnSecrets.at(-1)?.secrets).toEqual(VALUES.production);
  });
});
