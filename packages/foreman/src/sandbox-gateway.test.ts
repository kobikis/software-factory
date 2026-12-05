import { describe, expect, it } from "vitest";
import { createForeman, type InboxItem } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/demo-factory";
const DOWN =
  "The sandbox gateway isn't running, so the Run was not started: docker run failed: Cannot connect to the Docker daemon. " +
  'Sandboxes reach the network only through it (README "Sandbox network").';
const HOUR = 60 * 60 * 1000;

/** A Foreman in the fake world, with what the tests below read of it. */
function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const latest = (role?: string) => ports.agentRunner.runs.filter((started) => role === undefined || started.request.role === role).at(-1)!;
  const order = () => foreman.orders()[0]!;
  const run = (runId: string) => order().runs.find((candidate) => candidate.id === runId)!;
  const ticket = () => order().tickets[0]!;
  const gatewayItems = () => foreman.inbox().filter((item): item is Extract<InboxItem, { kind: "SandboxGatewayDown" }> => item.kind === "SandboxGatewayDown");
  async function start() {
    const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
    if (!started.ok) throw new Error(started.error);
  }
  /** Grilling, the spec Gate and Ticketing: the one Ticket's first Implementer Run is working. */
  async function building(roles: readonly string[] = ["frontend"]) {
    await start();
    await ports.agentRunner.finish(latest().runId);
    await ports.agentRunner.finish(latest().runId, "# Dark mode\n\nA toggle.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    const tickets = [{ key: "T1", title: "Toggle", body: "A toggle.", roles, blockedBy: [] }];
    await ports.agentRunner.finish(latest().runId, "```json\n" + JSON.stringify(tickets) + "\n```");
  }
  async function decide(item: InboxItem, decision: "approve" | "reject") {
    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision, from: "ui" });
    if (!result.ok) throw new Error(result.error);
  }
  return { ports, foreman, latest, order, run, ticket, gatewayItems, start, building, decide };
}

describe("a Run the sandbox gateway kept from starting", () => {
  it("opens an Inbox item saying why, and isn't a failed attempt or retried by itself", async () => {
    const { ports, foreman, order, run, ticket, gatewayItems, building } = factory();
    await building();
    const first = ticket().runId!;

    await ports.agentRunner.failGatewayDown(first, DOWN);
    await ports.clock.advance(HOUR);

    expect(run(first)).toMatchObject({ status: "SandboxFailed", failure: DOWN, attempt: 1 });
    expect(ticket().failures ?? 0).toBe(0);
    expect(ticket().runId).toBe(first);
    expect(ports.agentRunner.runs.filter((started) => started.request.role === "frontend")).toHaveLength(1);
    expect(gatewayItems()).toEqual([
      expect.objectContaining({
        kind: "SandboxGatewayDown",
        orderId: order().id,
        runId: first,
        role: "frontend",
        ticketId: ticket().id,
        reason: DOWN,
        title: `The sandbox gateway is down: the FRONTEND Run of Ticket #${ticket().id} didn't start`,
      }),
    ]);
    expect(order().conversation.at(-1)?.text).toContain(DOWN);
    expect(foreman.inbox().some((item) => item.kind === "FailedTicket")).toBe(false);
  });

  it("Retry starts the same attempt again", async () => {
    const { ports, run, ticket, gatewayItems, building, decide } = factory();
    await building();
    const first = ticket().runId!;
    await ports.agentRunner.failGatewayDown(first, DOWN);

    await decide(gatewayItems()[0]!, "approve");

    const retry = ticket().runId!;
    expect(retry).not.toBe(first);
    expect(run(retry)).toMatchObject({ status: "Running", attempt: 1 });
    expect(ticket().state).toBe("Running");
    expect(gatewayItems()).toEqual([]);
  });

  it("opens a new item when the gateway is still down on Retry", async () => {
    const { ports, ticket, gatewayItems, building, decide } = factory();
    await building();
    await ports.agentRunner.failGatewayDown(ticket().runId!, DOWN);
    await decide(gatewayItems()[0]!, "approve");

    await ports.agentRunner.failGatewayDown(ticket().runId!, DOWN);

    expect(gatewayItems()).toHaveLength(1);
    expect(gatewayItems()[0]!.runId).toBe(ticket().runId);
  });

  it("Stop hands the Ticket to the owner as a Failed Ticket", async () => {
    const { ports, foreman, ticket, gatewayItems, building, decide } = factory();
    await building();
    await ports.agentRunner.failGatewayDown(ticket().runId!, DOWN);

    await decide(gatewayItems()[0]!, "reject");

    expect(ticket().state).toBe("Failed");
    expect(foreman.inbox().find((item) => item.kind === "FailedTicket")).toMatchObject({ ticketId: ticket().id });
    expect(gatewayItems()).toEqual([]);
  });

  it("is a PM Run whose Retry starts its step again", async () => {
    const { ports, order, run, latest, gatewayItems, start, decide } = factory();
    await start();
    const first = latest().runId;

    await ports.agentRunner.failGatewayDown(first, DOWN);

    expect(run(first)).toMatchObject({ status: "SandboxFailed", failure: DOWN });
    expect(gatewayItems()).toEqual([expect.objectContaining({ runId: first, role: "pm", title: "The sandbox gateway is down: the PM Run didn't start" })]);
    expect(gatewayItems()[0]!.ticketId).toBeUndefined();

    await decide(gatewayItems()[0]!, "approve");

    expect(latest()).toMatchObject({ request: { role: "pm" } });
    expect(latest().runId).not.toBe(first);
    expect(ports.agentRunner.state(latest().runId)).toBe("Running");
    expect(order().phase).toBe("Grilling");
  });

  it("is a PM Run whose Stop fails it as any Run would", async () => {
    const { ports, run, latest, gatewayItems, start, decide } = factory();
    await start();
    const first = latest().runId;
    await ports.agentRunner.failGatewayDown(first, DOWN);

    await decide(gatewayItems()[0]!, "reject");

    expect(run(first)).toMatchObject({ status: "Failed", failure: DOWN });
    expect(latest().runId).toBe(first);
  });

  it("is a Reviewer Run whose Retry starts that Reviewer alone again", async () => {
    const { ports, latest, order, ticket, gatewayItems, building, decide } = factory();
    await building(["backend", "frontend"]);
    const branch = `factory/order-${order().id.slice(0, 8)}/ticket-${ticket().id}`;
    const sha = await ports.repo.commit(TARGET_REPO, branch, "Toggle.", { "src/toggle.ts": "dark" }, order().integrationBranch!);
    await ports.agentRunner.finish(ticket().runId!, "Toggle.", { branch, commits: [sha] });
    const reviewer = ports.agentRunner.runs.find((started) => started.request.readOnly === true && started.request.role === "frontend")!.runId;

    await ports.agentRunner.failGatewayDown(reviewer, DOWN);

    expect(ticket().state).toBe("InReview");
    expect(gatewayItems()).toEqual([expect.objectContaining({ runId: reviewer, role: "frontend", ticketId: ticket().id })]);

    await decide(gatewayItems()[0]!, "approve");

    expect(latest()).toMatchObject({ request: { role: "frontend", readOnly: true } });
    expect(latest().runId).not.toBe(reviewer);
  });

  it("is withdrawn when its Order is abandoned", async () => {
    const { ports, foreman, order, ticket, gatewayItems, building } = factory();
    await building();
    await ports.agentRunner.failGatewayDown(ticket().runId!, DOWN);

    await foreman.execute({ type: "AbandonOrder", orderId: order().id, from: "ui" });

    expect(gatewayItems()).toEqual([]);
    expect(ticket().state).toBe("Stopped");
  });
});
