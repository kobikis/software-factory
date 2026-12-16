import { createForeman, INBOX_CHOICE_TEXT, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText } from "./fakes.ts";

/** An Order started in the UI whose grilling Run did something, then failed. */
async function grillingFailed() {
  const ports = createFakePorts({ now: new Date("2026-12-11T10:00:00Z") });
  const real = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const foreman: Foreman = { ...real, execute: (command) => (commands.push(command), real.execute(command)) };
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  await ports.agentRunner.progress("run-1", { kind: "toolCall", name: "Read", args: "src/header.tsx" });
  await ports.agentRunner.fail("run-1", "claude-code exited with code 1: the agent crashed");
  const item = foreman.inbox().find((candidate) => candidate.kind === "RunFailed")!;
  const runFailedMessage = () => slack.messages().find((message) => message.text.includes("The PM Run failed while grilling"));
  await vi.waitFor(() => expect(runFailedMessage()).toBeDefined());
  const order = () => foreman.orders()[0]!;
  return { ports, foreman, commands, slack, item, runFailedMessage, order };
}

function click(itemId: string, actionId: "inbox_approve" | "inbox_reject", message: { channel: string; ts: string }) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: message.ts, channel_id: message.channel, is_ephemeral: false },
    channel: { id: message.channel },
    message: { type: "message", ts: message.ts, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

describe("a Run failed item in Slack", () => {
  it("is posted with the reason, the Run's last activity, and Retry and Abandon buttons", async () => {
    const { item, runFailedMessage } = await grillingFailed();

    const blocks = blocksText(runFailedMessage()!.blocks);
    expect(blocks).toContain("the agent crashed");
    expect(blocks).toContain("Read src/header.tsx");
    expect(blocks).toContain(INBOX_CHOICE_TEXT.RunFailed);
    expect(runFailedMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      block_id: `inbox:${item.id}`,
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Retry" }, style: "primary" },
        { action_id: "inbox_reject", value: item.id, text: { text: "Abandon" }, style: "danger" },
      ],
    });
  });

  it("retries when the owner clicks Retry, and replaces the buttons with the outcome", async () => {
    const { ports, slack, commands, item, runFailedMessage } = await grillingFailed();

    await slack.receive(click(item.id, "inbox_approve", runFailedMessage()!));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    expect(ports.agentRunner.runs).toHaveLength(2);
    await vi.waitFor(() => expect(runFailedMessage()?.text).toContain("*Retried* via Slack"));
    expect(runFailedMessage()?.blocks?.some((block) => block.type === "actions")).toBe(false);
  });

  it("abandons the Order when the owner clicks Abandon, without asking for a comment", async () => {
    const { slack, commands, item, runFailedMessage, order } = await grillingFailed();

    await slack.receive(click(item.id, "inbox_reject", runFailedMessage()!));

    expect(slack.modals()).toEqual([]);
    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "slack" });
    expect(order().phase).toBe("Abandoned");
    await vi.waitFor(() => expect(runFailedMessage()?.text).toContain("*Abandoned* via Slack"));
  });

  it("is updated in place when resolved in the UI", async () => {
    const { foreman, item, runFailedMessage } = await grillingFailed();

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(runFailedMessage()?.text).toContain("*Retried*"));
    expect(runFailedMessage()?.blocks?.some((block) => block.type === "actions")).toBe(false);
  });
});
