import { describe, expect, it } from "vitest";
import { createForeman, type ForemanOptions } from "./index.ts";
import { createFakePorts, InMemoryTracker } from "./fakes/index.ts";

const API = "kobikis/turncall-builder-api";
const WEB = "kobikis/turncall-builder-web";
const SPEC = "# Export orders as CSV\n\nAn export endpoint in the api, and a button in web that calls it.";

/** What a Ticketing Run ends with: Tickets as a JSON block, blockers first. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

/**
 * A multi-repo Order (api first, then web) whose spec the owner just
 * approved, so its Ticketing Run is the latest Run. Each repo has a tracker
 * of its own, as on GitHub, and each sees the other's Tickets for blockers.
 */
async function orderInTicketing(options: { spec?: string; targetRepos?: readonly string[]; foreman?: ForemanOptions } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-13T10:00:00Z") });
  const trackers = new Map<string, InMemoryTracker>();
  const trackerFor = (repo: string) => {
    if (!trackers.has(repo)) trackers.set(repo, new InMemoryTracker({ repos: (other) => trackerFor(other) }));
    return trackers.get(repo)!;
  };
  const foreman = createForeman({ ...ports, trackerFor }, options.foreman);
  const started = await foreman.execute({ type: "StartOrder", request: "Export orders as CSV", targetRepos: options.targetRepos ?? [API, WEB] });
  if (!started.ok) throw new Error(started.error);
  const latestRun = () => ports.agentRunner.runs.at(-1)!;
  await ports.agentRunner.finish(latestRun().runId);
  await ports.agentRunner.finish(latestRun().runId, options.spec ?? SPEC);
  const specGate = foreman.inbox()[0]!;
  await foreman.execute({ type: "ResolveInboxItem", itemId: specGate.id, decision: "approve", from: "ui" });
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  const runOf = (title: string) => order().runs.find((run) => run.ticketId === ticket(title).id && run.role !== "reviewer")!.id;
  return { ports, foreman, trackerFor, order, ticket, runOf, latestRun, ticketingRunId: latestRun().runId, specGate };
}

const EXPORT_TICKETS = [
  { key: "A1", repo: API, title: "Export endpoint", body: "GET /export returns CSV.", roles: ["backend"], touches: ["src/export/**"] },
  { key: "W1", repo: WEB, title: "Export button", body: "A button that calls /export.", roles: ["frontend"], touches: ["src/ui/**"], blockedBy: ["A1"] },
];

describe("Tickets of a multi-repo Order", () => {
  it("each name one of the Order's repos and open in that repo's tracker", async () => {
    const { ports, trackerFor, order, ticket, ticketingRunId } = await orderInTicketing();

    await ports.agentRunner.finish(ticketingRunId, ticketsMessage(EXPORT_TICKETS));

    expect(order().phase).toBe("Building");
    expect(ticket("Export endpoint")).toMatchObject({ targetRepo: API, id: expect.stringMatching(/^\d+$/) });
    expect(ticket("Export button")).toMatchObject({ targetRepo: WEB, id: `${WEB}#1`, blockedBy: [ticket("Export endpoint").id] });
    expect((await trackerFor(API).listTickets({ labels: [`order:${order().id}`] })).map((published) => published.title)).toEqual(["Export endpoint"]);
    expect(await trackerFor(WEB).listTickets({ labels: [`order:${order().id}`] })).toEqual([
      expect.objectContaining({ id: "1", title: "Export button", blockedBy: [`${API}#${ticket("Export endpoint").id}`] }),
    ]);
  });

  it("wait for a blocker in another repo, and start once it is done", async () => {
    const { ports, ticket, runOf, ticketingRunId } = await orderInTicketing();
    await ports.agentRunner.finish(ticketingRunId, ticketsMessage(EXPORT_TICKETS));

    expect(ticket("Export endpoint").state).toBe("Running");
    expect(ticket("Export button").state).toBe("Blocked");

    await ports.agentRunner.finishReviewed(runOf("Export endpoint"));

    expect(ticket("Export endpoint").state).toBe("Done");
    expect(ticket("Export button").state).toBe("Running");
  });
});

describe("Tickets refused when cut", () => {
  it.each([
    ["a Ticket without a repo", [{ key: "T1", title: "Export", body: "e", roles: ["backend"] }], "Ticket 1 names no repo"],
    [
      "a repo outside the Order",
      [{ key: "T1", repo: "kobikis/somewhere-else", title: "Export", body: "e", roles: ["backend"] }],
      'Ticket 1 names the repo "kobikis/somewhere-else", which isn\'t one of the Order\'s',
    ],
    [
      "repos that wait on each other",
      [
        { key: "A1", repo: API, title: "Endpoint", body: "e", roles: ["backend"] },
        { key: "W1", repo: WEB, title: "Button", body: "b", roles: ["frontend"], blockedBy: ["A1"] },
        { key: "A2", repo: API, title: "Endpoint docs", body: "d", roles: ["backend"], blockedBy: ["W1"] },
      ],
      `the blockers between repos make them wait on each other (${WEB} waits for ${API} waits for ${WEB})`,
    ],
  ])("send the PM back to re-split, for %s, saying why", async (_, tickets, reason) => {
    const { ports, order, ticketingRunId } = await orderInTicketing();

    await ports.agentRunner.finish(ticketingRunId, ticketsMessage(tickets));

    expect(order()).toMatchObject({ phase: "Ticketing", tickets: [] });
    expect(ports.agentRunner.continued).toEqual([{ runId: ticketingRunId, prompt: expect.stringContaining(reason) }]);
    expect(order().conversation.at(-1)).toMatchObject({ author: "Factory", text: expect.stringContaining(`${reason}`) });
    expect(order().conversation.at(-1)!.text).toContain("The PM re-splits them (1 of 2).");
  });

  it("cuts the re-split Tickets when the PM gets them right", async () => {
    const { ports, order, ticketingRunId } = await orderInTicketing();
    await ports.agentRunner.finish(ticketingRunId, ticketsMessage([{ key: "T1", title: "Export", body: "e", roles: ["backend"] }]));

    await ports.agentRunner.finish(ticketingRunId, ticketsMessage(EXPORT_TICKETS));

    expect(order().phase).toBe("Building");
    expect(order().tickets.map((ticket) => ticket.targetRepo)).toEqual([API, WEB]);
  });

  it("leaves the Order in Ticketing once the PM has re-split twice and still gets them wrong", async () => {
    const { ports, order, ticketingRunId } = await orderInTicketing();
    const wrong = ticketsMessage([{ key: "T1", title: "Export", body: "e", roles: ["backend"] }]);

    for (let attempt = 0; attempt < 3; attempt++) await ports.agentRunner.finish(ticketingRunId, wrong);

    expect(ports.agentRunner.continued).toHaveLength(2);
    expect(order()).toMatchObject({ phase: "Ticketing", tickets: [] });
    expect(order().conversation.at(-1)!.text).toMatch(/^Couldn't read the Tickets from the Ticketing Run: Ticket 1 names no repo[^]*\.$/);
    expect(order().conversation.at(-1)!.text).not.toContain("re-splits");
  });

  it("refuses a repo outside a one-repo Order too", async () => {
    const { ports, order, ticketingRunId } = await orderInTicketing({ targetRepos: [API] });

    await ports.agentRunner.finish(ticketingRunId, ticketsMessage([{ key: "T1", repo: WEB, title: "Export", body: "e", roles: ["backend"] }]));

    expect(order()).toMatchObject({ phase: "Ticketing", tickets: [] });
    expect(ports.agentRunner.continued).toHaveLength(1);
  });

  it("refuses blockers between repos that go against the spec's merge order", async () => {
    const spec = `${SPEC}\n\n## Merge order\n\n1. ${WEB}: the button is hidden until the api ships.\n2. ${API}: the endpoint.\n`;
    const { ports, order, ticketingRunId } = await orderInTicketing({ spec });

    await ports.agentRunner.finish(ticketingRunId, ticketsMessage(EXPORT_TICKETS));

    expect(order().phase).toBe("Ticketing");
    expect(ports.agentRunner.continued[0]!.prompt).toContain(`a Ticket in ${WEB} is blocked by a Ticket in ${API}, but the approved spec merges ${WEB} first.`);
  });
});

describe("cutting a multi-repo Order's Tickets", () => {
  it("builds two Tickets in different repos with the same touch side by side", async () => {
    const { ports, ticket, ticketingRunId } = await orderInTicketing();

    await ports.agentRunner.finish(
      ticketingRunId,
      ticketsMessage([
        { key: "A1", repo: API, title: "Api readme", body: "r", roles: ["backend"], touches: ["README.md"] },
        { key: "W1", repo: WEB, title: "Web readme", body: "r", roles: ["frontend"], touches: ["README.md"] },
      ]),
    );

    expect(ticket("Api readme").state).toBe("Running");
    expect(ticket("Web readme")).toMatchObject({ state: "Running", blockedBy: [] });
    expect(ticket("Web readme").sequencedAfter).toBeUndefined();
  });

  it("still builds two Tickets in one repo with the same touch one after another", async () => {
    const { ports, ticket, ticketingRunId } = await orderInTicketing();

    await ports.agentRunner.finish(
      ticketingRunId,
      ticketsMessage([
        { key: "W1", repo: WEB, title: "Readme", body: "r", roles: ["frontend"], touches: ["README.md"] },
        { key: "W2", repo: WEB, title: "Readme again", body: "r", roles: ["frontend"], touches: ["README.md"] },
      ]),
    );

    expect(ticket("Readme again")).toMatchObject({ state: "Blocked", sequencedAfter: [{ ticketId: ticket("Readme").id, reason: "both touch README.md" }] });
  });

  it("says which repo merges after which, from the Tickets' blockers", async () => {
    const { ports, order, ticketingRunId } = await orderInTicketing();

    await ports.agentRunner.finish(ticketingRunId, ticketsMessage(EXPORT_TICKETS));

    expect(order().conversation).toContainEqual(
      expect.objectContaining({ author: "Factory", text: `Cut 2 Tickets from the spec. ${WEB} merges after ${API}.` }),
    );
  });

  it("asks the Ticketing Run for a repo per Ticket, kept to the spec's merge order", async () => {
    const { latestRun } = await orderInTicketing();

    expect(latestRun().request.prompt).toContain(`This Order changes several repos: ${API}, ${WEB}. Give each Ticket the one repo it changes in "repo"`);
    expect(latestRun().request.prompt).toContain('"repo": "owner/name"');
  });
});

describe("a multi-repo Order's spec", () => {
  it("is asked for the merge order, and the spec Gate shows it with the safe-alone promise", async () => {
    const mergeOrder = `1. ${API}: the endpoint is new, so nothing calls it yet; safe on its own.\n2. ${WEB}: calls the endpoint, which is on main by then.`;
    const spec = `${SPEC}\n\n## Merge order\n\n${mergeOrder}\n\n## Out of scope\n\nPDF.`;
    const { ports, specGate } = await orderInTicketing({ spec });

    expect(ports.agentRunner.runs[1]!.request.prompt).toContain("Include a `## Merge order` section");
    expect(specGate).toMatchObject({ kind: "SpecGate", mergeOrder });
  });

  it("has no merge order at the spec Gate when the spec names none", async () => {
    const { specGate } = await orderInTicketing();

    expect(specGate.kind).toBe("SpecGate");
    expect(specGate).not.toHaveProperty("mergeOrder");
  });
});
