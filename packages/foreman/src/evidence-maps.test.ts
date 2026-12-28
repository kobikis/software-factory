import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";

const BODY = [
  "## What to build",
  "",
  "Remember the theme across visits.",
  "",
  "## Acceptance criteria",
  "",
  "- [ ] The theme is saved when it changes",
  "- [ ] A reload shows the saved theme",
].join("\n");

const TICKETS = [{ key: "T1", title: "Persist the choice", body: BODY, roles: ["backend"], risk: "low", blockedBy: [] }];

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

function withMap(summary: string, lines: readonly string[]): string {
  return [summary, "", "```evidence-map", ...lines, "```"].join("\n");
}

/** An Order building TICKETS: "Persist the choice" has its Implementer Run working. */
async function building(body = BODY) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(TICKETS.map((ticket) => ({ ...ticket, body }))));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = () => order().tickets[0]!;
  const integrationBranch = `factory/order-${orderId.slice(0, 8)}/integration`;
  const branch = `factory/order-${orderId.slice(0, 8)}/ticket-${ticket().id}`;
  /** The Ticket's working Implementer commits `files` (if any) on the Ticket's branch and finishes with `summary`. */
  async function implement(summary: (sha: string) => string, files?: Record<string, string>) {
    const runId = ticket().runId!;
    const sha = files === undefined ? undefined : await ports.repo.commit(TARGET_REPO, branch, "Save the theme", files, integrationBranch);
    await ports.agentRunner.finish(runId, summary(sha ?? ""), { branch, ...(sha !== undefined && { commits: [sha] }) });
    return { runId, sha: sha ?? "" };
  }
  const reviewers = () => ports.agentRunner.runs.filter((run) => run.request.readOnly === true && ports.agentRunner.state(run.runId) === "Running");
  const comments = async () => (await ports.tracker.listComments(ticket().id)).map((comment) => comment.body);
  return { foreman, ports, order, ticket, implement, reviewers, comments, branch, integrationBranch };
}

describe("Evidence maps", () => {
  it("tell the Implementer to end with one, criterion by criterion", async () => {
    const { ports, ticket } = await building();

    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket().runId)!;

    expect(request.prompt).toContain("```evidence-map");
    expect(request.prompt).toContain("<criterion>. <file> @ <commit>");
  });

  it("number the Ticket's top-level criteria alone, in the prompt, the finish check and the check before review", async () => {
    const nested = BODY.replace("when it changes", "when it changes\n  - in local storage\n  - for each visitor");
    const { ports, ticket, implement, reviewers } = await building(nested);

    const { request } = ports.agentRunner.runs.find((run) => run.runId === ticket().runId)!;
    expect(request.prompt).toContain("1. The theme is saved when it changes\n2. A reload shows the saved theme\n");
    expect(request.prompt).toContain("A list item nested under one of them is part of it, not a criterion of its own.");
    expect(request.criteriaCount).toBe(2);

    await implement((sha) => withMap("Saved the theme.", [`1. src/store.test.ts @ ${sha}`, `2. src/store.test.ts @ ${sha}`]), { "src/store.test.ts": "test" });

    expect(reviewers()).toHaveLength(1);
    expect(ticket().evidenceMap!.criteria.map((criterion) => criterion.text)).toEqual(["The theme is saved when it changes", "A reload shows the saved theme"]);
  });

  it("a good map reaches the Reviewers, with the map in their prompt, and shows on the Ticket and its landing comment", async () => {
    const { ports, ticket, implement, reviewers, comments } = await building();

    const { sha } = await implement(
      (sha) => withMap("Saved the theme.", [`1. src/store.test.ts @ ${sha} — saving on change`, `2. e2e/theme.spec.ts @ ${sha}`]),
      { "src/store.ts": "save", "src/store.test.ts": "test", "e2e/theme.spec.ts": "reload" },
    );

    const [reviewer] = reviewers();
    expect(reviewer).toBeDefined();
    expect(reviewer!.request.prompt).toContain("The Implementer's evidence map");
    expect(reviewer!.request.prompt).toContain("1. The theme is saved when it changes");
    expect(reviewer!.request.prompt).toContain(`src/store.test.ts @ ${sha} — saving on change`);
    // The raw block isn't repeated in the summary the Reviewers read.
    expect(reviewer!.request.prompt).not.toContain("```evidence-map");
    const map = {
      criteria: [
        { number: 1, text: "The theme is saved when it changes", proofs: [{ path: "src/store.test.ts", commit: sha, note: "saving on change" }] },
        { number: 2, text: "A reload shows the saved theme", proofs: [{ path: "e2e/theme.spec.ts", commit: sha }] },
      ],
    };
    expect(ticket().evidenceMap).toEqual(map);

    await ports.agentRunner.passReviews();

    expect(ticket().state).toBe("Done");
    expect(await comments()).toContainEqual(expect.stringMatching(/^Saved the theme\.\n\n\*\*Evidence map\*\*\n/));
    expect((await comments()).join("\n")).toContain(`2. A reload shows the saved theme: \`e2e/theme.spec.ts\` @ ${sha}`);
  });

  it("send a pass with a bad map back once with what's missing, then fail the attempt on a second bad map", async () => {
    const { ports, order, ticket, implement, reviewers, comments } = await building();

    const first = await implement((sha) => withMap("Saved the theme.", [`1. src/store.test.ts @ ${sha}`, `2. src/never.ts @ ${sha}`]), {
      "src/store.test.ts": "test",
    });

    expect(reviewers()).toEqual([]);
    const second = ticket().runId!;
    expect(second).not.toBe(first.runId);
    expect(ticket().state).toBe("Running");
    const { request } = ports.agentRunner.runs.find((run) => run.runId === second)!;
    expect(request).toMatchObject({ role: "backend", ticketId: ticket().id });
    expect(request.readOnly).toBeUndefined();
    expect(request.prompt).toMatch(/^\/mattpocock-skills:tdd /);
    expect(request.prompt).toContain("src/never.ts (criterion 2) isn't a file this Ticket's branch changed.");
    expect(order().runs.find((run) => run.id === first.runId)).toMatchObject({
      status: "Finished",
      evidenceProblems: ["src/never.ts (criterion 2) isn't a file this Ticket's branch changed."],
    });
    expect(order().runs.find((run) => run.id === second)?.attempt).toBe(order().runs.find((run) => run.id === first.runId)?.attempt);
    expect(await comments()).toContainEqual(expect.stringContaining("The evidence map doesn't hold up, so the work goes back to the Implementer once"));

    // The send-back pass may cite the first pass's files, but this map still misses a criterion.
    await ports.agentRunner.finish(second, withMap("Fixed the map.", [`1. src/store.test.ts @ ${first.sha}`]), {});

    expect(reviewers()).toEqual([]);
    expect(order().runs.find((run) => run.id === second)).toMatchObject({ status: "Failed" });
    expect(order().runs.find((run) => run.id === second)?.failure).toContain("A second bad evidence map");
    expect(order().runs.find((run) => run.id === second)?.failure).toContain('Acceptance criterion 2 ("A reload shows the saved theme") has no proof');
    expect(ticket().state).toBe("Retrying");
  });

  it("a later attempt on the same branch may cite an earlier attempt's commits, which are still on it", async () => {
    const { ports, order, ticket, implement, reviewers, branch, integrationBranch } = await building();
    // Attempt 1 commits the work on the Ticket's branch, then fails.
    const earlier = await ports.repo.commit(TARGET_REPO, branch, "Save and reload the theme", { "src/store.test.ts": "test", "e2e/theme.spec.ts": "reload" }, integrationBranch);
    await ports.agentRunner.fail(ticket().runId!, "The finish check timed out.");
    await ports.clock.advance(60_000);
    expect(order().runs.find((run) => run.id === ticket().runId)?.attempt).toBe(2);

    // Attempt 2 continues the branch, adds nothing, and proves the criteria with attempt 1's commit.
    await implement(() => withMap("The work was already there.", [`1. src/store.test.ts @ ${earlier.slice(0, 7)}`, `2. e2e/theme.spec.ts @ ${earlier}`]));

    expect(order().runs.find((run) => run.id === ticket().runId)?.evidenceProblems).toBeUndefined();
    expect(reviewers()).toHaveLength(1);
    expect(ticket().state).toBe("InReview");
  });

  it("refuses a commit that isn't on the Ticket's branch, or is already on the Integration Branch", async () => {
    const { ports, ticket, implement, branch, integrationBranch } = await building();
    const landed = await ports.repo.commit(TARGET_REPO, integrationBranch, "Another Ticket landed", { "src/landed.test.ts": "x" });
    const elsewhere = await ports.repo.commit(TARGET_REPO, "factory/somewhere-else", "Off the branch", { "src/other.test.ts": "y" }, integrationBranch);
    await ports.repo.commit(TARGET_REPO, branch, "Save the theme", { "src/store.test.ts": "test" }, integrationBranch);

    const { runId } = await implement(() => withMap("Saved the theme.", [`1. src/landed.test.ts @ ${landed}`, `2. src/other.test.ts @ ${elsewhere}`]));

    const run = ports.agentRunner.runs.find((candidate) => candidate.runId === ticket().runId)!;
    expect(run.runId).not.toBe(runId);
    expect(run.request.prompt).toContain(`Commit ${landed} (criterion 1) isn't on this Ticket's branch, or is already on the Integration Branch.`);
    expect(run.request.prompt).toContain("src/landed.test.ts (criterion 1) isn't a file this Ticket's branch changed.");
    expect(run.request.prompt).toContain(`Commit ${elsewhere} (criterion 2) isn't on this Ticket's branch, or is already on the Integration Branch.`);
    expect(run.request.prompt).toContain("src/other.test.ts (criterion 2) isn't a file this Ticket's branch changed.");
  });

  it("a send-back pass with a good map goes on to review", async () => {
    const { ports, ticket, implement, reviewers } = await building();
    const first = await implement(() => "Saved the theme.", { "src/store.test.ts": "test" });

    await ports.agentRunner.finish(
      ticket().runId!,
      withMap("Added the map.", [`1. src/store.test.ts @ ${first.sha}`, `2. src/store.test.ts @ ${first.sha}`]),
      {},
    );

    expect(reviewers()).toHaveLength(1);
    expect(ticket().state).toBe("InReview");
  });
});
