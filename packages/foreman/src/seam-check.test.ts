import { describe, expect, it } from "vitest";
import { createForeman, type InboxItem } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

/** An Order whose grilling is over, with its to-spec PM Run (run-2) working. */
async function writingSpec() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.ask("run-1", [{ question: "Who is this for?", recommendedAnswer: "Everyone." }]);
  await foreman.execute({ type: "Answer", orderId: started.orderId, text: "1 yes", from: "ui" });
  await ports.agentRunner.finish("run-1", "That's everything I need.");
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  const seamCheck = () => foreman.inbox().find((item): item is Extract<InboxItem, { kind: "SeamCheck" }> => item.kind === "SeamCheck");
  return { ports, foreman, orderId: started.orderId, order, seamCheck };
}

describe("to-spec's seam check", () => {
  it("becomes a SeamCheck Inbox item, not another grilling round in the conversation", async () => {
    const { ports, order, seamCheck } = await writingSpec();
    const conversation = order().conversation;

    await ports.agentRunner.ask("run-2", [{ question: "Should the toggle live in Settings or the header?", recommendedAnswer: "The header." }], "Checking the seams.");

    expect(seamCheck()).toMatchObject({
      kind: "SeamCheck",
      orderId: order().id,
      runId: "run-2",
      preamble: "Checking the seams.",
      questions: [{ question: "Should the toggle live in Settings or the header?", recommendedAnswer: "The header." }],
    });
    expect(seamCheck()!.title).toContain("Add a dark mode toggle");
    expect(order().conversation).toEqual(conversation);
    expect(order().awaitingAnswer).toBe(false);
    expect(order().runs.find((run) => run.id === "run-2")?.status).toBe("WaitingOnOwner");
  });

  it("is answered like a Question, from either Surface, and resumes the to-spec Run", async () => {
    const { ports, foreman, order, seamCheck } = await writingSpec();
    await ports.agentRunner.ask("run-2", [{ question: "Header or Settings?" }]);

    const answered = await foreman.execute({ type: "AnswerQuestion", itemId: seamCheck()!.id, text: "The header.", from: "slack" });

    expect(answered).toEqual({ ok: true, orderId: order().id });
    expect(seamCheck()).toBeUndefined();
    expect(ports.agentRunner.replies.at(-1)).toEqual({ runId: "run-2", reply: "The header." });
    expect(order().runs.find((run) => run.id === "run-2")?.status).toBe("Running");

    await ports.agentRunner.finish("run-2", SPEC);
    expect(order().phase).toBe("SpecGate");
  });

  it("can also be answered by replying in the Order's conversation, when it is the only thing waiting", async () => {
    const { ports, foreman, orderId, seamCheck } = await writingSpec();
    await ports.agentRunner.ask("run-2", [{ question: "Header or Settings?" }]);

    expect(await foreman.execute({ type: "Answer", orderId, text: "The header.", from: "ui" })).toEqual({ ok: true, orderId });
    expect(seamCheck()).toBeUndefined();
    expect(ports.agentRunner.replies.at(-1)).toEqual({ runId: "run-2", reply: "The header." });
  });

  it("can't be approved or rejected", async () => {
    const { ports, foreman, seamCheck } = await writingSpec();
    await ports.agentRunner.ask("run-2", [{ question: "Header or Settings?" }]);

    const decided = await foreman.execute({ type: "ResolveInboxItem", itemId: seamCheck()!.id, decision: "approve", from: "ui" });

    expect(decided.ok).toBe(false);
  });
});
