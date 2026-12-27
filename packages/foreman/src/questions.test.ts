import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type InboxItem } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

/** A diamond: tokens first, then the toggle and persistence side by side, then an end-to-end test. */
const DIAMOND = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Persist the choice", body: "Remember the theme.", roles: ["backend"], blockedBy: ["T1"] },
  { key: "T3", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: ["T1"] },
  { key: "T4", title: "End-to-end test", body: "Cover the toggle.", roles: ["frontend"], blockedBy: ["T2", "T3"] },
];

/** An Order building `tickets`, with its first Ticket's Run working. */
async function orderBuilding(tickets: unknown[] = DIAMOND) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", SPEC);
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  const runOf = (title: string) => ticket(title).runId!;
  const questions = () => foreman.inbox().filter((item): item is Extract<InboxItem, { kind: "Question" }> => item.kind === "Question");
  return { foreman, ports, events, orderId, order, ticket, runOf, questions };
}

/** The same Order with its first Ticket done, so the middle of the diamond is running side by side. */
async function middleRunning() {
  const context = await orderBuilding();
  await context.ports.agentRunner.finishReviewed(context.runOf("Theme tokens"), "Added the tokens.");
  return context;
}

const QUESTION = { question: "Should the toggle follow the OS setting?", recommendedAnswer: "Yes, until the owner picks one." };

describe("an Implementer's question", () => {
  it("is what the Implementer is told to do when it's genuinely stuck, rather than guess", async () => {
    const { ports, runOf } = await orderBuilding();

    const prompt = ports.agentRunner.runs.find((run) => run.runId === runOf("Theme tokens"))!.request.prompt;

    expect(prompt).toMatch(/genuinely stuck.*ask the owner.*rather than guess/i);
  });

  it("labels its Ticket needs-info, comments the question on it, and opens a Question in the Inbox", async () => {
    const { ports, foreman, events, orderId, ticket, runOf, order } = await middleRunning();
    const toggle = ticket("Header toggle");

    await ports.agentRunner.ask(runOf("Header toggle"), [QUESTION], "I'm stuck on one thing.");

    const published = await ports.tracker.getTicket(toggle.id);
    expect(published?.labels).toContain("needs-info");
    expect((await ports.tracker.listComments(toggle.id)).at(-1)?.body).toContain("Should the toggle follow the OS setting?");
    expect(foreman.inbox()).toEqual([
      {
        id: expect.any(String),
        kind: "Question",
        openedAt: "2026-12-04T10:00:00.000Z",
        title: `Answer the FRONTEND Implementer on Ticket #${toggle.id}: Header toggle`,
        orderId,
        ticketId: toggle.id,
        runId: runOf("Header toggle"),
        preamble: "I'm stuck on one thing.",
        questions: [QUESTION],
      },
    ]);
    expect(ticket("Header toggle").state).toBe("NeedsInfo");
    expect(order().runs.find((run) => run.id === runOf("Header toggle"))?.status).toBe("WaitingOnOwner");
    expect(order().awaitingAnswer).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "InboxItemOpened", item: { kind: "Question" }, order: { id: orderId } });
  });
});

describe("a Reviewer's or Lens's question", () => {
  it("names the Reviewer, not an Implementer, in its Inbox title", async () => {
    const { ports, ticket, runOf, questions } = await orderBuilding();
    await ports.agentRunner.finish(runOf("Theme tokens"), "Added the tokens.");
    const reviewer = ports.agentRunner.runs.find((run) => run.request.readOnly === true && run.request.role === "frontend")!;

    await ports.agentRunner.ask(reviewer.runId, [QUESTION]);

    expect(questions().map((item) => item.title)).toEqual([`Answer the FRONTEND Reviewer on Ticket #${ticket("Theme tokens").id}: Theme tokens`]);
  });

  it("names a Lens as a Lens", async () => {
    const { ports, ticket, runOf, questions } = await orderBuilding([{ ...DIAMOND[0], risk: "high" }]);
    await ports.agentRunner.finish(runOf("Theme tokens"), "Added the tokens.");
    const lens = ports.agentRunner.runs.find((run) => run.request.readOnly === true && run.request.role === "security")!;

    await ports.agentRunner.ask(lens.runId, [QUESTION]);

    expect(questions().map((item) => item.title)).toEqual([`Answer the SECURITY Lens on Ticket #${ticket("Theme tokens").id}: Theme tokens`]);
  });
});

describe("answering a Question", () => {
  async function asked() {
    const context = await middleRunning();
    const runId = context.runOf("Header toggle");
    await context.ports.agentRunner.ask(runId, [QUESTION]);
    return { ...context, runId, item: context.questions()[0]! };
  }

  it("resumes the same Run session with the answer and takes needs-info off the Ticket", async () => {
    const { foreman, ports, events, ticket, order, runId, item } = await asked();
    const toggleId = ticket("Header toggle").id;

    const result = await foreman.execute({ type: "AnswerQuestion", itemId: item.id, text: "  Yes, follow the OS.  ", from: "slack" });

    expect(result).toEqual({ ok: true, orderId: order().id });
    expect(ports.agentRunner.replies).toEqual([{ runId, reply: "Yes, follow the OS." }]);
    expect(ports.agentRunner.state(runId)).toBe("Running");
    expect((await ports.tracker.getTicket(toggleId))?.labels).not.toContain("needs-info");
    expect((await ports.tracker.listComments(toggleId)).at(-1)?.body).toContain("Yes, follow the OS.");
    expect(foreman.inbox()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "InboxItemResolved",
        item: expect.objectContaining({
          id: item.id,
          resolution: { outcome: "Answered", from: "slack", comment: "Yes, follow the OS.", at: expect.any(String) },
        }),
      }),
    );
    expect(ticket("Header toggle").state).toBe("Running");
    expect(order().runs.find((run) => run.id === runId)?.status).toBe("Running");
  });

  it("finishes the Ticket as usual once the resumed Run is done", async () => {
    const { foreman, ports, ticket, runId, item } = await asked();
    await foreman.execute({ type: "AnswerQuestion", itemId: item.id, text: "Yes.", from: "ui" });

    await ports.agentRunner.finishReviewed(runId, "Added the toggle.");

    expect(ticket("Header toggle").state).toBe("Done");
    expect((await ports.tracker.getTicket(ticket("Header toggle").id))?.state).toBe("closed");
  });

  it("refuses an empty answer, an answer to no open Question, and approving or rejecting a Question", async () => {
    const { foreman, ports, item } = await asked();

    expect(await foreman.execute({ type: "AnswerQuestion", itemId: item.id, text: " ", from: "ui" })).toEqual({
      ok: false,
      error: "An answer needs some text.",
    });
    expect(await foreman.execute({ type: "AnswerQuestion", itemId: "nope", text: "Yes", from: "ui" })).toEqual({
      ok: false,
      error: "That Question is already answered, or there is no such Question.",
    });
    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" })).toEqual({
      ok: false,
      error: "A Question needs an answer, not a decision.",
    });
    expect(ports.agentRunner.replies).toEqual([]);
    expect(foreman.inbox()).toHaveLength(1);
  });

  it("is resolved on every Surface by whichever answers first", async () => {
    const { foreman, item } = await asked();
    await foreman.execute({ type: "AnswerQuestion", itemId: item.id, text: "Yes.", from: "ui" });

    expect(await foreman.execute({ type: "AnswerQuestion", itemId: item.id, text: "No.", from: "slack" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("already answered"),
    });
  });
});

describe("the rest of the Order while a Question is open", () => {
  const FOUR_INDEPENDENT = ["A", "B", "C", "D"].map((key) => ({ key, title: key, body: key, roles: ["backend"], blockedBy: [] }));

  it("keeps working: the other Tickets finish, and the next Frontier Ticket starts", async () => {
    const { ports, order, ticket, runOf } = await orderBuilding(FOUR_INDEPENDENT);
    expect(order().tickets.map((candidate) => candidate.state)).toEqual(["Running", "Running", "Running", "Ready"]);

    await ports.agentRunner.ask(runOf("A"), [QUESTION]);
    await ports.agentRunner.finishReviewed(runOf("B"), "Did B.");

    expect(ticket("A").state).toBe("NeedsInfo");
    expect(ticket("B").state).toBe("Done");
    expect(ticket("D").state).toBe("Running");
    expect(order().phase).toBe("Building");
  });
});

describe("pausing the Order", () => {
  it("pauses when every remaining Ticket waits on a Question, directly or behind one", async () => {
    const { ports, order, runOf, events } = await middleRunning();
    await ports.agentRunner.ask(runOf("Header toggle"), [QUESTION]);
    expect(order().phase).toBe("Building");

    await ports.agentRunner.finishReviewed(runOf("Persist the choice"), "Saved it.");

    expect(order().phase).toBe("Paused");
    expect(events).toContainEqual(expect.objectContaining({ type: "OrderPhaseChanged", order: expect.objectContaining({ phase: "Paused" }) }));
    expect(order().conversation.at(-1)).toMatchObject({
      author: "Factory",
      text: "Paused: every remaining Ticket waits on your answer to a Question in the Inbox.",
    });
  });

  it("resumes building when a Question is answered, and goes on to finish the Order", async () => {
    const { foreman, ports, order, runOf, questions } = await middleRunning();
    await ports.agentRunner.ask(runOf("Header toggle"), [QUESTION]);
    await ports.agentRunner.finishReviewed(runOf("Persist the choice"), "Saved it.");

    await foreman.execute({ type: "AnswerQuestion", itemId: questions()[0]!.id, text: "Yes.", from: "ui" });
    expect(order().phase).toBe("Building");

    await ports.agentRunner.finishReviewed(runOf("Header toggle"), "Added the toggle.");
    await ports.agentRunner.finishReviewed(runOf("End-to-end test"), "Covered it.");
    expect(order().phase).toBe("Verifying");
  });

  it("resumes building as soon as one of several Questions is answered", async () => {
    const { foreman, ports, order, runOf, questions } = await middleRunning();
    await ports.agentRunner.ask(runOf("Header toggle"), [QUESTION]);
    await ports.agentRunner.ask(runOf("Persist the choice"), [{ question: "Cookie or local storage?" }]);
    expect(order().phase).toBe("Paused");

    await foreman.execute({ type: "AnswerQuestion", itemId: questions()[0]!.id, text: "Yes.", from: "ui" });
    expect(order().phase).toBe("Building");
  });

  it("doesn't pause while a Ticket has failed, since that isn't waiting on a Question", async () => {
    const { ports, order, runOf } = await middleRunning();
    await ports.agentRunner.fail(runOf("Persist the choice"), "Tests would not pass.");

    await ports.agentRunner.ask(runOf("Header toggle"), [QUESTION]);

    expect(order().phase).toBe("Building");
  });

  it("can be abandoned while paused: the waiting Runs stop and their Questions are withdrawn", async () => {
    const { foreman, ports, order, runOf, ticket, events } = await middleRunning();
    const toggleRun = runOf("Header toggle");
    await ports.agentRunner.ask(toggleRun, [QUESTION]);
    await ports.agentRunner.finishReviewed(runOf("Persist the choice"), "Saved it.");

    await foreman.execute({ type: "AbandonOrder", orderId: order().id, from: "slack" });

    expect(order().phase).toBe("Abandoned");
    expect(ports.agentRunner.state(toggleRun)).toBe("Stopped");
    expect(ticket("Header toggle").state).toBe("Stopped");
    expect(foreman.inbox()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "InboxItemResolved", item: expect.objectContaining({ kind: "Question", resolution: expect.objectContaining({ outcome: "Withdrawn" }) }) }),
    );
  });
});

describe("a Question whose Ticket is closed on the tracker", () => {
  it("is withdrawn within a minute: the Ticket is done, its Run stops, and the Order goes on", async () => {
    const { ports, foreman, order, runOf, ticket, questions } = await middleRunning();
    const toggle = ticket("Header toggle");
    await ports.agentRunner.ask(toggle.runId!, [QUESTION]);
    await ports.agentRunner.finishReviewed(runOf("Persist the choice"), "Saved it.");
    expect(order().phase).toBe("Paused");

    // The owner decides that it needs no answer, on GitHub; no event tells the Foreman.
    await ports.tracker.closeTicket(toggle.id);
    await ports.clock.advance(60_000);

    expect(questions()).toEqual([]);
    expect(ports.agentRunner.state(toggle.runId!)).toBe("Stopped");
    expect(order().runs.find((run) => run.id === toggle.runId)!.status).toBe("Stopped");
    expect(ticket("Header toggle").state).toBe("Done");
    expect((await ports.tracker.getTicket(toggle.id))!.labels).not.toContain("needs-info");
    expect(order().conversation.map((message) => message.text)).toContain(`Ticket #${toggle.id} was closed on the tracker, so it counts as done and its Question is withdrawn.`);
    // What it blocked starts.
    expect(order().phase).toBe("Building");
    expect(ticket("End-to-end test").state).toBe("Running");
    expect(foreman.inbox()).toEqual([]);
  });

  it("goes on to Verifying when it was the last Ticket", async () => {
    const { ports, order, runOf, ticket, questions } = await orderBuilding([DIAMOND[0]!]);
    await ports.agentRunner.ask(runOf("Theme tokens"), [QUESTION]);

    await ports.tracker.closeTicket(ticket("Theme tokens").id);
    await ports.clock.advance(60_000);

    expect(questions()).toEqual([]);
    expect(order().phase).toBe("Verifying");
  });

  it("stays while its Ticket is open, or can't be read", async () => {
    const { ports, runOf, ticket, questions } = await orderBuilding([DIAMOND[0]!]);
    await ports.agentRunner.ask(runOf("Theme tokens"), [QUESTION]);
    await ports.clock.advance(60_000);
    expect(questions()).toHaveLength(1);

    await ports.tracker.closeTicket(ticket("Theme tokens").id);
    ports.tracker.getTicket = () => Promise.reject(new Error("GitHub is down"));
    await ports.clock.advance(60_000);
    expect(questions()).toHaveLength(1);
    expect(ticket("Theme tokens").state).toBe("NeedsInfo");
  });
});

describe("answering in the Order's conversation", () => {
  it("answers the Order's one open Question when no grilling round is waiting", async () => {
    const { foreman, ports, orderId, runOf } = await middleRunning();
    await ports.agentRunner.ask(runOf("Header toggle"), [QUESTION]);

    const result = await foreman.execute({ type: "Answer", orderId, text: "Yes.", from: "slack" });

    expect(result).toEqual({ ok: true, orderId });
    expect(ports.agentRunner.replies).toEqual([{ runId: runOf("Header toggle"), reply: "Yes." }]);
    expect(foreman.inbox()).toEqual([]);
  });

  it("refuses when more than one Question is open, since it can't tell which is meant", async () => {
    const { foreman, ports, orderId, runOf } = await middleRunning();
    await ports.agentRunner.ask(runOf("Header toggle"), [QUESTION]);
    await ports.agentRunner.ask(runOf("Persist the choice"), [{ question: "Cookie or local storage?" }]);

    expect(await foreman.execute({ type: "Answer", orderId, text: "Yes.", from: "slack" })).toEqual({
      ok: false,
      error: "2 Questions are open in this Order. Answer each one from its Inbox item.",
    });
    expect(ports.agentRunner.replies).toEqual([]);
  });
});
