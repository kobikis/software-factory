import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";

/** What a Ticketing Run ends with: Tickets as a JSON block, blockers first. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

const TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember the theme.", roles: ["backend"], blockedBy: [] },
  { key: "T3", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: ["T1", "T2"] },
];

/** An Order whose spec was approved; `cut()` finishes its Ticketing Run with `tickets`. */
async function approvedOrder(options: { maxConcurrentRuns?: number } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  const cut = (tickets: unknown[] = TICKETS) => ports.agentRunner.finish("run-3", ticketsMessage(tickets));
  /** Does a Ticket Run's work: commits on its own branch, cut from where the Run was told to start. */
  async function work(title: string, commits: { subject: string; files: Record<string, string> }[]) {
    const runId = ticket(title).runId!;
    const { request } = ports.agentRunner.runs.find((run) => run.runId === runId)!;
    const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${request.ticketId}`;
    const shas: string[] = [];
    for (const commit of commits) {
      shas.push(await ports.repo.commit(TARGET_REPO, branch, commit.subject, commit.files, request.baseBranch));
    }
    return { runId, branch, shas };
  }
  return { foreman, ports, events, orderId, order, ticket, cut, work };
}

describe("the Order's Integration Branch", () => {
  it("is created when the Order's first Ticket Run starts, and every Ticket Run starts from it", async () => {
    const { ports, events, order, cut } = await approvedOrder();
    expect(order().integrationBranch).toBeUndefined();

    await cut();

    const integrationBranch = `factory/order-${order().id.slice(0, 8)}/integration`;
    expect(order().integrationBranch).toBe(integrationBranch);
    expect(ports.agentRunner.runs.slice(3).map((run) => run.request.baseBranch)).toEqual([
      integrationBranch,
      integrationBranch,
    ]);
    const firstTicketRun = events.find((event) => event.type === "RunStarted" && event.runId === "run-4");
    expect(firstTicketRun?.order?.integrationBranch).toBe(integrationBranch);
    // It exists: a branch can be cut from it.
    await expect(ports.repo.commit(TARGET_REPO, "probe", "Probe", { "p.ts": "p" }, integrationBranch)).resolves.toBeTruthy();
  });

  it("isn't created while the Order is still being specced", async () => {
    const { ports, order } = await approvedOrder();

    expect(order().integrationBranch).toBeUndefined();
    await expect(ports.repo.commit(TARGET_REPO, "probe", "Probe", {}, `factory/order-${order().id.slice(0, 8)}/integration`)).rejects.toThrow();
  });

  it("lands a finished Ticket Run's commits, which the Ticket lists", async () => {
    const { ports, events, order, ticket, cut, work } = await approvedOrder();
    await cut();
    const { runId, branch, shas } = await work("Theme tokens", [
      { subject: "Add theme tokens", files: { "src/theme.ts": "dark" } },
      { subject: "Document the tokens", files: { "docs/theme.md": "tokens" } },
    ]);

    await ports.agentRunner.finishReviewed(runId, "Added the tokens.", { branch, commits: shas });

    const landed = [
      { sha: shas[0], subject: "Add theme tokens" },
      { sha: shas[1], subject: "Document the tokens" },
    ];
    expect(ticket("Theme tokens")).toMatchObject({ state: "Done", commits: landed });
    expect(await ports.repo.log(TARGET_REPO, order().integrationBranch!)).toEqual(landed);
    expect(order().runs.find((run) => run.id === runId)).toMatchObject({ status: "Finished", branch, commits: shas });
    expect(events.find((event) => event.type === "RunFinished" && event.runId === runId)).toBeDefined();
  });

  it("gives the Tickets a blocker freed the blocker's work to start from", async () => {
    const { ports, ticket, cut, work } = await approvedOrder();
    await cut();
    const tokens = await work("Theme tokens", [{ subject: "Add theme tokens", files: { "src/theme.ts": "dark" } }]);
    await ports.agentRunner.finishReviewed(tokens.runId, "", { branch: tokens.branch, commits: tokens.shas });
    const persist = await work("Persist the choice", [{ subject: "Save the theme", files: { "src/store.ts": "save" } }]);
    await ports.agentRunner.finishReviewed(persist.runId, "", { branch: persist.branch, commits: persist.shas });

    // The toggle builds on both: editing the tokens file cleanly needs the tokens to be there.
    const toggle = await work("Header toggle", [{ subject: "Add the toggle", files: { "src/theme.ts": "dark+toggle" } }]);
    await ports.agentRunner.finishReviewed(toggle.runId, "", { branch: toggle.branch, commits: toggle.shas });

    expect(ticket("Header toggle")).toMatchObject({ state: "Done", commits: [{ subject: "Add the toggle" }] });
  });

  it("fails a Ticket Run whose work conflicts with what already landed, with the files in the reason", async () => {
    const { ports, events, order, ticket, cut, work } = await approvedOrder();
    await cut();
    const tokens = await work("Theme tokens", [{ subject: "Dark tokens", files: { "src/theme.ts": "dark" } }]);
    const persist = await work("Persist the choice", [{ subject: "Light tokens", files: { "src/theme.ts": "light" } }]);
    await ports.agentRunner.finishReviewed(tokens.runId, "", { branch: tokens.branch, commits: tokens.shas });
    const before = await ports.repo.log(TARGET_REPO, order().integrationBranch!);

    await ports.agentRunner.finishReviewed(persist.runId, "Saved it.", { branch: persist.branch, commits: persist.shas });

    const reason = `Its branch ${persist.branch} conflicts with the Integration Branch ${order().integrationBranch} in src/theme.ts.`;
    expect(events.find((event) => event.type === "RunFailed" && event.runId === persist.runId)).toMatchObject({ reason });
    expect(order().runs.find((run) => run.id === persist.runId)?.status).toBe("Failed");
    // A failed attempt like any other: the Ticket is retried from the Integration Branch as it now stands.
    expect(ticket("Persist the choice")).toMatchObject({ state: "Retrying" });
    expect(ticket("Persist the choice").commits).toBeUndefined();
    expect(order().conversation.at(-1)?.text).toContain(reason);
    expect(await ports.repo.log(TARGET_REPO, order().integrationBranch!)).toEqual(before);
    expect((await ports.tracker.getTicket(ticket("Persist the choice").id))?.state).toBe("open");
  });

  it("fails a Ticket Run whose branch can't be merged at all", async () => {
    const { ports, order, ticket, cut } = await approvedOrder();
    await cut();
    const runId = ticket("Theme tokens").runId!;

    await ports.agentRunner.finishReviewed(runId, "", { branch: "factory/gone", commits: ["abc"] });

    expect(ticket("Theme tokens").state).toBe("Retrying");
    expect(order().conversation.at(-1)?.text).toMatch(/Couldn't merge factory\/gone into the Integration Branch: .*factory\/gone/);
  });

  it("starts no Ticket Run when the Integration Branch can't be created, and says why", async () => {
    const { ports, order, ticket, cut } = await approvedOrder();
    ports.repo.createBranch = async () => {
      throw new Error("the clone is locked");
    };

    await cut();

    expect(ports.agentRunner.runs).toHaveLength(3);
    expect(ticket("Theme tokens").state).toBe("Ready");
    expect(order().integrationBranch).toBeUndefined();
    expect(order().conversation.at(-1)?.text).toBe("Couldn't create the Integration Branch: the clone is locked");
  });
});
