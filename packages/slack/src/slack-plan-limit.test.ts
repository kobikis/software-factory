import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText } from "./fakes.ts";

const HOUR = 60 * 60_000;
const LIMIT = { message: "You've hit your session limit · resets 3:45pm", resetsAt: "2026-12-04T15:45:00.000Z" };

/** An Order started in the UI whose grilling Run hit the plan's usage limit. */
async function planLimitHit() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  await ports.agentRunner.fail("run-1", LIMIT.message, LIMIT);
  const item = foreman.inbox().find((candidate) => candidate.kind === "PlanLimit")!;
  const planLimitMessage = () => slack.messages().find((message) => message.text.includes("plan limit was reached"));
  await vi.waitFor(() => expect(planLimitMessage()).toBeDefined());
  return { ports, foreman, slack, item, planLimitMessage };
}

describe("a plan-limit pause in Slack", () => {
  it("is posted in the factory channel with the reset time, and Resume now and Keep waiting buttons", async () => {
    const { item, planLimitMessage } = await planLimitHit();

    expect(planLimitMessage()).toMatchObject({ channel: "CFACTORY", text: expect.stringContaining("15:45") });
    const blocks = blocksText(planLimitMessage()!.blocks);
    expect(blocks).toContain(`<!date^${Date.parse(LIMIT.resetsAt) / 1000}^`);
    expect(blocks).toContain("resets 3:45pm");
    expect(planLimitMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Resume now" } },
        { action_id: "inbox_reject", value: item.id, text: { text: "Keep waiting" } },
      ],
    });
  });

  it("loses its buttons when the limit resets on its own", async () => {
    const { ports, planLimitMessage } = await planLimitHit();

    await ports.clock.advance(6 * HOUR);

    await vi.waitFor(() => expect(planLimitMessage()!.text).toContain("*Withdrawn:* Claude's plan limit reset"));
    expect(planLimitMessage()!.blocks!.some((block) => block.type === "actions")).toBe(false);
  });
});
