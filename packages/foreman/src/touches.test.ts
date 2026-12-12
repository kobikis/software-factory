import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { globsIntersect, ticketSequence } from "./touches.ts";

// Spec #175 change 3: Tickets name the paths they touch, and Tickets whose
// paths overlap are built one after another, so they never fight over the
// same lines when they land (Order 0f3a6976 looped 9 times on CLAUDE.md).

const REPO = "kobikis/example-app";

/** What a Ticketing Run ends with: Tickets as a JSON block, blockers first. */
function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

/** A Ticket the PM proposes, touching `touches` (left out when undefined). */
function proposed(key: string, touches?: readonly string[], blockedBy: readonly string[] = []) {
  return { key, title: key, body: `Do ${key}.`, roles: ["backend"], risk: "low", blockedBy, ...(touches === undefined ? {} : { touches }) };
}

/** An Order whose Ticketing Run (run-3) ends with `tickets`. */
async function cut(tickets: unknown[]) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Adopt the new pipeline", targetRepo: REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Pipeline\n\nAdopt it.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  return { foreman, ports, order, ticket };
}

describe("Tickets that touch the same shared file", () => {
  it("are built in plan order: the later one starts only after the earlier lands", async () => {
    const { ports, ticket } = await cut([proposed("T1", ["CLAUDE.md", "src/a.py"]), proposed("T2", ["src/b.py", "CLAUDE.md"])]);

    expect(ticket("T2")).toMatchObject({ blockedBy: [ticket("T1").id], state: "Blocked" });
    expect(await ports.tracker.getTicket(ticket("T2").id)).toMatchObject({ blockedBy: [ticket("T1").id] });
    expect(ticket("T1").state).toBe("Running");

    await ports.agentRunner.finishReviewed(ticket("T1").runId!);

    expect(ticket("T1").state).toBe("Done");
    expect(ticket("T2").state).toBe("Running");
  });
});

describe("Tickets whose touches overlap", () => {
  it.each([
    ["a glob and a path under it", ["src/a/**"], ["src/a/b.py"]],
    ["two globs some path matches both of", ["src/*/models.py"], ["src/billing/*.py"]],
    ["a directory and a file in it", ["src/a/"], ["src/a/deep/c.py"]],
    ["all docs indexes and one of them", ["docs/**/index.md"], ["docs/ui/index.md"]],
  ])("wait for the earlier one: %s", async (_, first, second) => {
    const { ticket } = await cut([proposed("T1", first), proposed("T2", second)]);

    expect(ticket("T2")).toMatchObject({ blockedBy: [ticket("T1").id], state: "Blocked" });
  });

  it.each([
    ["disjoint directories", ["src/a/**"], ["src/b/**"]],
    ["a glob that stays in its segment", ["src/*.py"], ["src/a/b.py"]],
    ["a different case", ["src/Models.py"], ["src/models.py"]],
    ["different shared files", ["CLAUDE.md"], ["README.md"]],
    ["two different docs indexes", ["docs/api/index.md"], ["docs/ui/index.md"]],
  ])("build side by side when they don't: %s", async (_, first, second) => {
    const { ticket } = await cut([proposed("T1", first), proposed("T2", second)]);

    expect(ticket("T2")).toMatchObject({ blockedBy: [], state: "Running" });
  });
});

describe("the edges touches add", () => {
  it("keep the PM's own blockers, add each overlap once, and say why", async () => {
    const { ports, ticket } = await cut([
      proposed("T1", ["CLAUDE.md"]),
      proposed("T2", ["src/api/**"]),
      proposed("T3", ["src/api/routes.py", "CLAUDE.md"], ["T1"]),
    ]);
    const [t1, t2] = [ticket("T1").id, ticket("T2").id];

    expect(ticket("T3")).toMatchObject({
      touches: ["src/api/routes.py", "CLAUDE.md"],
      blockedBy: [t1, t2],
      sequencedAfter: [{ ticketId: t2, reason: "src/api/** overlaps src/api/routes.py" }],
    });
    expect(await ports.tracker.getTicket(ticket("T3").id)).toMatchObject({ blockedBy: [t1, t2] });
  });

  it("name the shared file two Tickets both touch", async () => {
    const { ticket } = await cut([proposed("T1", ["src/a.py", "CLAUDE.md"]), proposed("T2", ["CLAUDE.md"])]);

    expect(ticket("T2").sequencedAfter).toEqual([{ ticketId: ticket("T1").id, reason: "both touch CLAUDE.md" }]);
  });

  it("sequence two Tickets on a docs index only when both list the same index file", async () => {
    const { ticket } = await cut([
      proposed("T1", ["docs/guide/index.md"]),
      proposed("T2", ["docs/api/index.md"]),
      proposed("T3", ["docs/guide/index.md"]),
    ]);

    expect(ticket("T2").sequencedAfter ?? []).toEqual([]);
    expect(ticket("T3").sequencedAfter).toEqual([{ ticketId: ticket("T1").id, reason: "both touch docs/guide/index.md" }]);
  });

  it("sequence two Tickets that both touch the ADR index under docs/adr", async () => {
    const { ticket } = await cut([proposed("T1", ["docs/adr/README.md", "docs/adr/0019-a.md"]), proposed("T2", ["docs/adr/README.md", "docs/adr/0020-b.md"])]);

    expect(ticket("T2").sequencedAfter).toEqual([{ ticketId: ticket("T1").id, reason: "both touch docs/adr/README.md" }]);
  });

  it("only point back in plan order, so they never make a cycle", async () => {
    const { ticket } = await cut([proposed("T1", ["CLAUDE.md"]), proposed("T2", ["CLAUDE.md"]), proposed("T3", ["CLAUDE.md"])]);
    const [t1, t2] = [ticket("T1").id, ticket("T2").id];

    expect([ticket("T1").blockedBy, ticket("T2").blockedBy, ticket("T3").blockedBy]).toEqual([[], [t1], [t1, t2]]);
  });

  it("aren't there for Tickets that don't name their touches, as before", async () => {
    const { ticket } = await cut([proposed("T1"), proposed("T2", ["CLAUDE.md"]), proposed("T3"), proposed("T4", ["CLAUDE.md"])]);

    expect(ticket("T1")).not.toHaveProperty("touches");
    expect(ticket("T1")).not.toHaveProperty("sequencedAfter");
    expect(ticket("T3").blockedBy).toEqual([]);
    expect(ticket("T4").blockedBy).toEqual([ticket("T2").id]);
    expect(["T1", "T2", "T3", "T4"].map((key) => ticket(key).state)).toEqual(["Running", "Running", "Running", "Blocked"]);
  });
});

describe("the PM's touches", () => {
  it("are asked for in the to-tickets prompt, with the shared files", async () => {
    const { ports } = await cut([proposed("T1")]);

    const prompt = ports.agentRunner.runs[2]!.request.prompt;
    expect(prompt).toContain('"touches": ["src/cart/**", "CLAUDE.md"]');
    expect(prompt).toContain("CLAUDE.md, AGENTS.md, README.md, docs/**/index.md, adr/README.md");
  });

  it.each([
    ["touches that aren't a list", "src/a.py", "touches as a list of repo-relative paths or globs"],
    ["a touch that isn't text", [3], "touches as a list of repo-relative paths or globs"],
    ["an absolute path", ["/etc/hosts"], 'touches "/etc/hosts", which isn\'t repo-relative'],
    ["a path out of the repo", ["src/../../secrets"], 'touches "src/../../secrets", which leaves the repo'],
    ["an empty touch", [" "], "which is empty"],
  ])("refuse %s, like an unknown area", async (_, touches, error) => {
    const { order } = await cut([{ ...proposed("T1"), touches }]);

    expect(order()).toMatchObject({ phase: "Ticketing", tickets: [] });
    expect(order().conversation.at(-1)?.text).toContain(error);
  });
});

describe("whether two globs overlap", () => {
  it.each([
    ["src/**/b.py", "src/b.py", true],
    ["src/**/b.py", "src/x/y/b.py", true],
    ["src/**/b.py", "src/xb.py", false],
    ["**/*.md", "docs/guide/intro.md", true],
    ["**", "anything/at/all.txt", true],
    ["./src/a.py", "src/a.py", true],
    ["src/?.py", "src/ab.py", false],
    ["src/*", "src/a/b.py", false],
    ["src/*_test.py", "src/cart_*.py", true],
  ])("%s and %s: %s", (a, b, overlap) => {
    expect(globsIntersect(a, b)).toBe(overlap);
    expect(globsIntersect(b, a)).toBe(overlap);
  });
});

describe("a Ticket's place in the build order, as the Order page shows it", () => {
  it("lists its touches, the PM's blockers, and each derived blocker with its reason", () => {
    const ticket = {
      touches: ["CLAUDE.md", "src/api/**"],
      blockedBy: ["551", "554", "556"],
      sequencedAfter: [
        { ticketId: "554", reason: "both touch CLAUDE.md" },
        { ticketId: "556", reason: "src/api/** overlaps src/api/routes.py" },
      ],
    };

    expect(ticketSequence(ticket)).toEqual({
      touches: ["CLAUDE.md", "src/api/**"],
      blockedBy: ["551"],
      after: ["After #554: both touch CLAUDE.md", "After #556: src/api/** overlaps src/api/routes.py"],
    });
  });

  it("is just the PM's blockers for a Ticket cut without touches", () => {
    expect(ticketSequence({ blockedBy: ["3"] })).toEqual({ touches: [], blockedBy: ["3"], after: [] });
  });
});
