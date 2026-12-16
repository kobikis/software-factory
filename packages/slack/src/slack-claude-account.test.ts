import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, blocksText } from "./fakes.ts";
import { renderDecisionRefusal } from "./render.ts";

const CREDIT = { kind: "credit", message: "Credit balance is too low" } as const;
const CREDENTIAL = { kind: "credential", message: "API Error: 401 Invalid bearer token" } as const;

/** Two Orders started in the UI; the first one's grilling Run was refused by Claude's account. */
async function refused() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  await foreman.execute({ type: "StartOrder", request: "Add a changelog page", targetRepo: "kobikis/other-app" });
  await ports.agentRunner.refuse("run-1", CREDIT);
  const item = foreman.inbox().find((candidate) => candidate.kind === "ClaudeAccount")!;
  const accountMessage = () => slack.messages().find((message) => message.text.startsWith("*Inbox:* Claude's account refused the work"));
  await vi.waitFor(() => expect(accountMessage()).toBeDefined());
  return { ports, foreman, slack, item, accountMessage };
}

function click(actionId: string, itemId: string, messageTs: string) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: messageTs, channel_id: "CFACTORY", is_ephemeral: false },
    channel: { id: "CFACTORY" },
    message: { type: "message", ts: messageTs, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

describe("a Claude account hold in Slack", () => {
  it("is posted in the factory channel with the reason, where to fix it, and Resume and Stop buttons", async () => {
    const { item, accountMessage } = await refused();

    expect(accountMessage()).toMatchObject({ channel: "CFACTORY" });
    const blocks = blocksText(accountMessage()!.blocks);
    expect(blocks).toContain("Credit balance is too low");
    expect(blocks).toContain("`ANTHROPIC_API_KEY`");
    expect(blocks).toContain("`CLAUDE_CODE_OAUTH_TOKEN`");
    expect(blocks).toContain("Factory settings → Claude for the factory");
    expect(accountMessage()!.blocks!.find((block) => block.type === "actions")).toMatchObject({
      elements: [
        { action_id: "inbox_approve", value: item.id, text: { text: "Resume" } },
        {
          action_id: "inbox_reject",
          value: item.id,
          text: { text: "Stop" },
          // Slack asks before Stop acts, naming the Orders it abandons.
          confirm: { text: { text: expect.stringContaining("Add a dark mode toggle; Add a changelog page") }, confirm: { text: "Stop" } },
        },
      ],
    });
  });

  it("updates the message in place when another refusal changes its reason", async () => {
    const { ports, accountMessage } = await refused();

    await ports.agentRunner.refuse("run-2", CREDENTIAL);

    await vi.waitFor(() => expect(blocksText(accountMessage()!.blocks)).toContain("Invalid bearer token"));
    expect(accountMessage()!.text).toContain("refused the factory's credential");
    expect(accountMessage()!.blocks!.some((block) => block.type === "actions")).toBe(true);
  });

  it("resumes from the Resume button, and says Resumed in place", async () => {
    const { foreman, slack, item, accountMessage } = await refused();

    await slack.receive(click("inbox_approve", item.id, accountMessage()!.ts));

    expect(foreman.inbox().some((candidate) => candidate.kind === "ClaudeAccount")).toBe(false);
    await vi.waitFor(() => expect(accountMessage()!.text).toContain("*Resumed* via Slack."));
    expect(accountMessage()!.blocks!.some((block) => block.type === "actions")).toBe(false);
  });

  it("keeps the hold when Claude still refuses the credential on Resume: says why where it was pressed, and shows the new reason in place", async () => {
    const { ports, foreman, slack, item, accountMessage } = await refused();
    ports.claudeAccountCheck.answer = { ok: false, refusal: "credential", message: "Claude refused the API key: it's wrong or revoked." };

    await slack.receive(click("inbox_approve", item.id, accountMessage()!.ts));

    expect(foreman.inbox().some((candidate) => candidate.kind === "ClaudeAccount")).toBe(true);
    await vi.waitFor(() =>
      expect(slack.messages()).toContainEqual(
        expect.objectContaining({ channel: "CFACTORY", text: expect.stringMatching(/^Couldn't resume: Claude still refuses the work, so the hold stays: Claude refused the API key/) }),
      ),
    );
    await vi.waitFor(() => expect(accountMessage()!.text).toContain("refused the factory's credential"));
    expect(blocksText(accountMessage()!.blocks)).toContain("Claude refused the API key");
    expect(accountMessage()!.blocks!.some((block) => block.type === "actions")).toBe(true);
  });

  it("abandons the held Orders from the Stop button, and says Stopped in place", async () => {
    const { foreman, slack, item, accountMessage } = await refused();

    await slack.receive(click("inbox_reject", item.id, accountMessage()!.ts));

    expect(foreman.orders().map((order) => order.phase)).toEqual(["Abandoned", "Abandoned"]);
    await vi.waitFor(() => expect(accountMessage()!.text).toContain("*Stopped* via Slack."));
  });

  it("words a refused decision in the item's own buttons' words", () => {
    expect(renderDecisionRefusal("approve", "Claude still refuses the work.", "ClaudeAccount")).toBe("Couldn't resume: Claude still refuses the work.");
    expect(renderDecisionRefusal("reject", "That Inbox item is already resolved.", "ClaudeAccount")).toBe("Couldn't stop: That Inbox item is already resolved.");
  });
});
