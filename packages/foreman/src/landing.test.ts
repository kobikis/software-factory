import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

/** Three Tickets built in parallel, as #556–#558 were: nothing blocks any of them. */
const PARALLEL = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember the theme.", roles: ["backend"], blockedBy: [] },
  { key: "T3", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: [] },
];

/** An Order building `PARALLEL`, each Ticket's first Implementer Run started. */
async function building(tickets: readonly unknown[] = PARALLEL) {
  const ports = createFakePorts({ now: new Date("2026-12-12T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  const orderId = started.orderId;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  const integration = () => order().integrationBranch!;
  const branchOf = (title: string) => `factory/order-${orderId.slice(0, 8)}/ticket-${ticket(title).id}`;
  /** The Ticket's Implementer commits on its branch, cut from the Integration Branch as it is now; it finishes with `finish`. */
  async function commitWork(title: string, files: Record<string, string>, subject = `Work on ${title}`) {
    const runId = ticket(title).runId!;
    const sha = await ports.repo.commit(TARGET_REPO, branchOf(title), subject, files, integration());
    return { runId, sha, finish: () => ports.agentRunner.finish(runId, `Did ${title}.`, { branch: branchOf(title), commits: [sha] }) };
  }
  /** The Ticket's Implementer commits on its branch and finishes. */
  async function implement(title: string, files: Record<string, string>) {
    const work = await commitWork(title, files);
    await work.finish();
    return work;
  }
  const reviewersOf = (title: string) => ports.agentRunner.runs.filter((run) => run.request.readOnly === true && run.request.ticketId === ticket(title).id);
  const passReviews = (title: string) => ports.agentRunner.passReviews(ticket(title).id);
  const request = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request;
  return { foreman, ports, events, order, ticket, integration, branchOf, commitWork, implement, reviewersOf, passReviews, request };
}

describe("refreshing a Ticket's branch on the Integration Branch", () => {
  it("merges what landed meanwhile into the branch before its Reviewers start, so they review the merged work", async () => {
    const { ports, ticket, integration, branchOf, implement, reviewersOf, passReviews } = await building();
    await implement("Theme tokens", { "src/theme.ts": "dark\n" });
    await passReviews("Theme tokens");

    await implement("Persist the choice", { "src/store.ts": "save\n" });

    expect(await ports.repo.readFile(TARGET_REPO, branchOf("Persist the choice"), "src/theme.ts")).toBe("dark\n");
    expect(reviewersOf("Persist the choice").length).toBeGreaterThan(0);
    for (const reviewer of reviewersOf("Persist the choice")) expect(reviewer.request.baseBranch).toBe(branchOf("Persist the choice"));
    await passReviews("Persist the choice");
    expect(ticket("Persist the choice")).toMatchObject({ state: "Done", commits: [{ subject: "Work on Persist the choice" }] });
    expect(ports.repo.fileAt(TARGET_REPO, integration(), "src/store.ts")).toBe("save\n");
  });

  it("commits a clean merge of what landed during review before landing, and lands only the Ticket's own work", async () => {
    const { ports, ticket, integration, branchOf, implement, passReviews } = await building();
    await implement("Theme tokens", { "src/theme.ts": "dark\n" });
    const persist = await implement("Persist the choice", { "src/store.ts": "save\n" });
    await passReviews("Theme tokens");

    await passReviews("Persist the choice");

    expect(ticket("Persist the choice")).toMatchObject({ state: "Done", commits: [{ sha: persist.sha, subject: "Work on Persist the choice" }] });
    const branch = await ports.repo.log(TARGET_REPO, branchOf("Persist the choice"));
    expect(branch.map((commit) => commit.subject)).toEqual(["Work on Theme tokens", "Work on Persist the choice"]);
    expect(ports.repo.fileAt(TARGET_REPO, branchOf("Persist the choice"), "src/theme.ts")).toBe("dark\n");
    expect((await ports.repo.log(TARGET_REPO, integration())).map((commit) => commit.subject)).toEqual([
      "Work on Theme tokens",
      "Work on Persist the choice",
    ]);
  });
});

describe("landing what was reviewed", () => {
  it("never lands a branch something moved while its Reviewers worked: the attempt fails, saying so", async () => {
    const { ports, events, ticket, integration, branchOf, implement, passReviews } = await building();
    const { runId } = await implement("Theme tokens", { "src/theme.ts": "dark\n" });
    await ports.repo.commit(TARGET_REPO, branchOf("Theme tokens"), "Not reviewed", { "src/theme.ts": "other\n" });

    await passReviews("Theme tokens");

    expect(events.find((event) => event.type === "RunFailed")).toMatchObject({ runId, reason: expect.stringMatching(/as when it was reviewed/) });
    expect(ticket("Theme tokens").state).not.toBe("Done");
    expect(await ports.repo.log(TARGET_REPO, integration())).toEqual([]);
  });
});

describe("a conflict pass", () => {
  it("starts when the branch conflicts with what landed, with the merge in progress and the conflicted files and Tickets in its prompt", async () => {
    const { events, order, ticket, integration, commitWork, implement, reviewersOf, passReviews, request } = await building();
    const persist = await commitWork("Persist the choice", { "src/theme.ts": "light\n", "src/store.ts": "save\n" });
    await implement("Theme tokens", { "src/theme.ts": "dark\n" });
    await passReviews("Theme tokens");

    await persist.finish();

    expect(events.filter((event) => event.type === "RunFailed")).toEqual([]);
    expect(reviewersOf("Persist the choice")).toEqual([]);
    const passId = ticket("Persist the choice").runId!;
    expect(passId).not.toBe(persist.runId);
    expect(ticket("Persist the choice")).toMatchObject({ state: "Running" });
    expect(ticket("Persist the choice").failures ?? 0).toBe(0);
    const pass = request(passId);
    expect(pass).toMatchObject({ role: "backend", ticketId: ticket("Persist the choice").id, mergeAtStart: integration(), baseBranch: integration() });
    expect(pass.prompt).toContain("Resolve the merge conflict on Ticket");
    expect(pass.prompt).toContain(`git merge --no-commit ${integration()}`);
    expect(pass.prompt).toContain(`- src/theme.ts (changed by Ticket #${ticket("Theme tokens").id}: Theme tokens)`);
    expect(pass.prompt).not.toContain("src/store.ts");
    expect(order().runs.find((run) => run.id === passId)).toMatchObject({ status: "Running", conflicts: ["src/theme.ts"] });
    expect(order().runs.find((run) => run.id === persist.runId)?.status).toBe("Finished");
    expect(order().conversation.at(-1)?.text).toContain("conflicts with the Integration Branch");
  });

  it("starts when the Integration Branch moved during review and the branch no longer lands, without counting a failure", async () => {
    const { events, ticket, implement, passReviews, request } = await building();
    await implement("Theme tokens", { "src/theme.ts": "dark\n" });
    const persist = await implement("Persist the choice", { "src/theme.ts": "light\n" });
    await passReviews("Theme tokens");

    await passReviews("Persist the choice");

    expect(events.filter((event) => event.type === "RunFailed")).toEqual([]);
    const passId = ticket("Persist the choice").runId!;
    expect(passId).not.toBe(persist.runId);
    expect(ticket("Persist the choice")).toMatchObject({ state: "Running" });
    expect(ticket("Persist the choice").failures ?? 0).toBe(0);
    expect(request(passId).prompt).toContain(`- src/theme.ts (changed by Ticket #${ticket("Theme tokens").id}: Theme tokens)`);
  });

  it("lands three Tickets editing the same lines, built in parallel, one after another (#556–#558)", async () => {
    const { ports, events, order, ticket, integration, branchOf, implement, passReviews } = await building();
    const titles = ["Theme tokens", "Persist the choice", "Header toggle"];
    for (const title of titles) await implement(title, { "CLAUDE.md": `# App\n\n${title}\n` });

    // Each Ticket's work passes review; whichever no longer lands gets a conflict pass, whose agent resolves the merge keeping both.
    for (let round = 0; round < 10 && titles.some((title) => ticket(title).state !== "Done"); round++) {
      for (const title of titles) {
        const current = ticket(title);
        if (current.state === "InReview") await passReviews(title);
        const pass = ticket(title);
        const request = ports.agentRunner.runs.find((run) => run.runId === pass.runId)?.request;
        if (pass.state === "Running" && request?.mergeAtStart !== undefined && ports.agentRunner.state(pass.runId!) === "Running") {
          const kept = ports.repo.fileAt(TARGET_REPO, integration(), "CLAUDE.md")!;
          const sha = ports.repo.resolveMerge(TARGET_REPO, branchOf(title), integration(), `Merge ${integration()}`, { "CLAUDE.md": `${kept}${title}\n` });
          await ports.agentRunner.finish(pass.runId!, `Resolved the conflict on ${title}.`, { branch: branchOf(title), commits: [sha] });
        }
      }
    }

    for (const title of titles) expect(ticket(title).state).toBe("Done");
    expect(events.filter((event) => event.type === "RunFailed")).toEqual([]);
    expect(order().tickets.every((candidate) => (candidate.failures ?? 0) === 0)).toBe(true);
    const merged = ports.repo.fileAt(TARGET_REPO, integration(), "CLAUDE.md")!;
    for (const title of titles) expect(merged).toContain(title);
  });

  it("stops the Ticket when its conflict pass ends with the same paths still conflicted: one FailedTicket item, no third Run", async () => {
    const { foreman, ports, order, ticket, branchOf, commitWork, implement, passReviews } = await building();
    const persist = await commitWork("Persist the choice", { "src/theme.ts": "light\n" });
    await implement("Theme tokens", { "src/theme.ts": "dark\n" });
    await passReviews("Theme tokens");
    await persist.finish();
    const passId = ticket("Persist the choice").runId!;
    const runsBefore = ports.agentRunner.runs.length;

    await ports.agentRunner.finish(passId, "Gave up resolving.", { branch: branchOf("Persist the choice"), commits: [] });

    expect(ports.agentRunner.runs.length).toBe(runsBefore);
    expect(ticket("Persist the choice")).toMatchObject({ state: "Failed", runId: passId });
    const items = foreman.inbox().filter((item) => item.kind === "FailedTicket");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ ticketId: ticket("Persist the choice").id, repeated: { kind: "conflict", subject: ["src/theme.ts"] } });
    expect(order().runs.find((run) => run.id === passId)).toMatchObject({ status: "Failed", failureSignature: { kind: "conflict", subject: ["src/theme.ts"] } });
  });

  it("stops the Ticket after 3 conflict passes in a row on the same paths, whichever work caused them; none counts as a failure", async () => {
    const { foreman, ports, ticket, integration, branchOf, commitWork, implement, passReviews } = await building([
      ...PARALLEL,
      { key: "T4", title: "Footer note", body: "A note in the footer.", roles: ["frontend"], blockedBy: [] },
    ]);
    const persist = await commitWork("Persist the choice", { "CLAUDE.md": "# App\n\nPersist\n" });
    await implement("Theme tokens", { "CLAUDE.md": "# App\n\nTheme\n" });
    await passReviews("Theme tokens");
    await persist.finish();

    // Each pass resolves the merge, but other work on CLAUDE.md lands meanwhile: two other Tickets, then a commit of no Ticket.
    const landMeanwhile = [
      async () => {
        await implement("Header toggle", { "CLAUDE.md": "# App\n\nHeader\n" });
        await passReviews("Header toggle");
      },
      async () => {
        await implement("Footer note", { "CLAUDE.md": "# App\n\nFooter\n" });
        await passReviews("Footer note");
      },
      async () => {
        await ports.repo.commit(TARGET_REPO, integration(), "Other work", { "CLAUDE.md": "# App\n\nOther\n" });
      },
    ];
    const passes: string[] = [];
    for (const land of landMeanwhile) {
      const passId = ticket("Persist the choice").runId!;
      passes.push(passId);
      expect(ports.agentRunner.runs.find((run) => run.runId === passId)!.request.mergeAtStart).toBe(integration());
      expect(ticket("Persist the choice").failures ?? 0).toBe(0);
      const kept = ports.repo.fileAt(TARGET_REPO, integration(), "CLAUDE.md")!;
      const sha = ports.repo.resolveMerge(TARGET_REPO, branchOf("Persist the choice"), integration(), `Merge ${integration()}`, { "CLAUDE.md": `${kept}Persist\n` });
      await land();
      await ports.agentRunner.finish(passId, "Resolved the conflict.", { branch: branchOf("Persist the choice"), commits: [sha] });
    }

    expect(new Set(passes).size).toBe(3);
    expect(ticket("Persist the choice")).toMatchObject({ state: "Failed", runId: passes[2] });
    const items = foreman.inbox().filter((item) => item.kind === "FailedTicket");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ repeated: { kind: "conflict", subject: ["CLAUDE.md"], times: 3 } });
    expect(items[0]!.title).toContain("(the same conflict 3 times in a row)");
  });
});

describe("Resolve the conflict on a Ticket stopped on a repeated conflict", () => {
  async function stoppedOnAConflict() {
    const context = await building();
    const { ports, ticket, branchOf, commitWork, implement, passReviews } = context;
    const persist = await commitWork("Persist the choice", { "src/theme.ts": "light\n" });
    await implement("Theme tokens", { "src/theme.ts": "dark\n" });
    await passReviews("Theme tokens");
    await persist.finish();
    const passId = ticket("Persist the choice").runId!;
    await ports.agentRunner.finish(passId, "Gave up resolving.", { branch: branchOf("Persist the choice"), commits: [] });
    const item = context.foreman.inbox().find((candidate) => candidate.kind === "FailedTicket")!;
    return { ...context, item, passId };
  }

  it("starts exactly one conflict pass, with a fresh prompt saying an earlier pass left the conflict", async () => {
    const { foreman, ports, ticket, integration, item, passId, request } = await stoppedOnAConflict();
    const runs = ports.agentRunner.runs.length;

    const result = await foreman.execute({ type: "ResolveConflict", itemId: item.id, from: "ui" });
    const again = await foreman.execute({ type: "ResolveConflict", itemId: item.id, from: "slack" });

    expect(result).toEqual({ ok: true, orderId: item.orderId });
    expect(again.ok).toBe(false);
    expect(ports.agentRunner.runs).toHaveLength(runs + 1);
    const next = ticket("Persist the choice").runId!;
    expect(next).not.toBe(passId);
    expect(ticket("Persist the choice")).toMatchObject({ state: "Running", failures: 0 });
    expect(ticket("Persist the choice").conflict).toBeUndefined();
    expect(request(next)).toMatchObject({ mergeAtStart: integration() });
    expect(request(next).prompt).toContain("Resolve the merge conflict on Ticket");
    expect(request(next).prompt).toContain("An earlier conflict pass on this Ticket ended with these same paths still conflicted");
    expect(foreman.inbox().filter((candidate) => candidate.kind === "FailedTicket")).toEqual([]);
    expect((await ports.tracker.getTicket(ticket("Persist the choice").id))?.labels).toContain("ready-for-agent");
  });

  it("stops the Ticket again, with a new item, if that pass leaves the same conflict too", async () => {
    const { foreman, ports, ticket, branchOf, item } = await stoppedOnAConflict();
    await foreman.execute({ type: "ResolveConflict", itemId: item.id, from: "ui" });
    const runs = ports.agentRunner.runs.length;

    await ports.agentRunner.finish(ticket("Persist the choice").runId!, "Still stuck.", { branch: branchOf("Persist the choice"), commits: [] });

    expect(ports.agentRunner.runs).toHaveLength(runs);
    expect(ticket("Persist the choice").state).toBe("Failed");
    const items = foreman.inbox().filter((candidate) => candidate.kind === "FailedTicket");
    expect(items).toHaveLength(1);
    expect(items[0]!.id).not.toBe(item.id);
  });
});
