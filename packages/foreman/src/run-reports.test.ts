import { describe, expect, it } from "vitest";
import { createForeman, skillPrompt, type ForemanEvent } from "./index.ts";
import { createFakePorts, FAKE_BASE_IMAGE } from "./fakes/index.ts";

async function grillingOrder() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({
    type: "StartOrder",
    request: "Add a dark mode toggle",
    targetRepo: "kobikis/example-app",
  });
  if (!started.ok) throw new Error(started.error);
  const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;
  return { foreman, ports, events, orderId: started.orderId, order };
}

const COST = { inputTokens: 1200, outputTokens: 300, cacheCreationInputTokens: 0, cacheReadInputTokens: 8000, estimatedUsd: 0.37 };

describe("skills", () => {
  it("starts grilling with grill-with-docs as a plugin slash command, in the Order's Target Repo", async () => {
    const { ports, orderId } = await grillingOrder();

    expect(ports.agentRunner.runs[0]!.request).toEqual({
      role: "pm",
      orderId,
      targetRepo: "kobikis/example-app",
      image: FAKE_BASE_IMAGE,
      prompt: expect.stringMatching(/^\/mattpocock-skills:grill-with-docs Add a dark mode toggle\n/),
      model: "claude-opus-5-5",
      budgetUsd: 5,
    });
  });

  it.each([
    ["to-spec", "Order 12", "/mattpocock-skills:to-spec Order 12"],
    ["to-tickets", "#41", "/mattpocock-skills:to-tickets #41"],
    ["retro", "", "/mattpocock-skills:retro"],
  ])("invokes %s by its slash command rather than leaving it to the model", (skill, args, prompt) => {
    expect(skillPrompt(skill, args)).toBe(prompt);
  });
});

describe("what a Run reports", () => {
  it("keeps the Run's latest Cost on its view and tells every Surface, and later events carry it", async () => {
    const { ports, order, events } = await grillingOrder();

    await ports.agentRunner.reportCost("run-1", COST);

    expect(order().runs[0]).toMatchObject({ id: "run-1", role: "pm", status: "Running", cost: COST });
    expect(events.at(-1)).toMatchObject({ type: "CostUpdated", runId: "run-1", order: { runs: [{ cost: COST }] } });
    await ports.agentRunner.ask("run-1", [{ question: "Who is this for?" }]);
    expect(events.at(-1)).toMatchObject({
      type: "MessagePosted",
      order: { runs: [{ status: "WaitingOnOwner", cost: COST }] },
    });
  });

  it("records the branch and commits a finished Run made", async () => {
    const { ports, order, events } = await grillingOrder();

    await ports.agentRunner.finish("run-1", undefined, { branch: "factory/order-1/pm-1", commits: ["a1", "b2"] });

    const finishedRun = {
      id: "run-1",
      role: "pm",
      status: "Finished",
      branch: "factory/order-1/pm-1",
      commits: ["a1", "b2"],
    };
    expect(order().runs[0]).toMatchObject(finishedRun);
    expect(events.find((event) => event.type === "RunFinished")).toMatchObject({ order: { runs: [finishedRun] } });
  });

  it("adds activity to the Run's activity stream and tells every Surface, without changing its status", async () => {
    const { ports, order, events } = await grillingOrder();

    await ports.agentRunner.progress("run-1", { kind: "toolCall", name: "Read", args: "GLOSSARY.md" });
    await ports.clock.advance(5000);
    await ports.agentRunner.progress("run-1", { kind: "text", text: "Reading the glossary." });

    expect(order().runs[0]).toMatchObject({
      id: "run-1",
      role: "pm",
      status: "Running",
      lastActivityAt: "2026-12-04T10:00:05.000Z",
      activity: [
        { kind: "toolCall", name: "Read", args: "GLOSSARY.md", at: "2026-12-04T10:00:00.000Z" },
        { kind: "text", text: "Reading the glossary.", at: "2026-12-04T10:00:05.000Z" },
      ],
    });
    expect(events.at(-1)).toMatchObject({ type: "RunProgressed", runId: "run-1", order: { runs: [{ lastActivityAt: "2026-12-04T10:00:05.000Z" }] } });
  });

  it("keeps only the Run's latest 20 activities", async () => {
    const { ports, order } = await grillingOrder();

    for (let index = 1; index <= 25; index++) await ports.agentRunner.progress("run-1", { kind: "text", text: `Step ${index}` });

    const activity = order().runs[0]!.activity!;
    expect(activity).toHaveLength(20);
    expect(activity[0]).toMatchObject({ text: "Step 6" });
    expect(activity.at(-1)).toMatchObject({ text: "Step 25" });
  });
});
