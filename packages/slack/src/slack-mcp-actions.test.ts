import { createForeman, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

// Calls to an MCP connection's Ask tools in Slack (ADR-0017): the proposal
// shows the connection, the tool and the arguments as pretty-printed JSON,
// whole and in code blocks, with Approve and Reject, in the Task's thread.

const THREAD = { channel: "CWORK", threadTs: "1700100001.000100" };
const ARGS = { title: "Plan <v2>", body: "Ship *it* & rest.\n```\nnpm test\n```" };
const CALL = { connection: "notes", tool: "create_note", arguments: ARGS };
const ACTION = { kind: "send" as const, target: "MCP connection notes", summary: "Call create_note on notes", body: JSON.stringify(ARGS, null, 2), mcp: CALL };

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-10T10:00:00Z") });
  const foreman = createForeman(ports);
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  const asked = await foreman.execute({ type: "StartAssistantTask", text: "note down the plan", from: "slack", slackThread: THREAD });
  if (!asked.ok) throw new Error(asked.error);
  const item = () => foreman.inbox().find((candidate) => candidate.kind === "AssistantAction") as Extract<InboxItem, { kind: "AssistantAction" }>;
  const message = () => slack.messages().find((candidate) => candidate.text.startsWith("*Inbox:*"));
  return { ports, foreman, slack, taskId: asked.taskId, item, message };
}

function sections(blocks: readonly unknown[] | undefined): string[] {
  return (blocks ?? []).flatMap((block) => {
    const { type, text } = block as { type: string; text?: { text: string } };
    return type === "section" && text ? [text.text] : [];
  });
}

function unfenced(code: string): string {
  return code
    .replace(/^```|```$/g, "")
    .replace(/​/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

describe("calls to an MCP connection's Ask tools in Slack (ADR-0017)", () => {
  it("show the connection, the tool and the arguments as pretty-printed JSON, whole, with Approve and Reject, in the Task's thread", async () => {
    const { ports, taskId, message } = await setup();

    await ports.assistant.proposeAction(taskId, "a1", ACTION);

    await vi.waitFor(() => expect(message()).toBeDefined());
    expect(message()).toMatchObject({ channel: THREAD.channel, threadTs: THREAD.threadTs });
    const texts = sections(message()!.blocks);
    expect(texts[1]).toBe(
      "_The Assistant would call a tool on your MCP connection notes. Nothing is sent unless you approve; then the factory has the Assistant gateway make exactly this call, once, and shows the answer on the Task._\n*Connection:* notes\n*Tool:* `create_note`",
    );
    const code = texts.filter((text) => text.startsWith("```"));
    expect(code.map(unfenced).join("")).toBe(JSON.stringify(ARGS, null, 2));
    const buttons = message()!.blocks!.find((block) => block.type === "actions") as { elements: { text: { text: string } }[] };
    expect(buttons.elements.map((button) => button.text.text)).toEqual(["Approve", "Reject"]);
  });

  it("show arguments near the 3,000-character limit whole, split across blocks Slack takes", async () => {
    const { ports, taskId, message } = await setup();
    const args = { items: Array.from({ length: 120 }, (_, n) => `note ${n} <&>`) };
    expect(JSON.stringify(args).length).toBeLessThanOrEqual(3000);

    await ports.assistant.proposeAction(taskId, "a1", { ...ACTION, mcp: { ...CALL, arguments: args } });

    await vi.waitFor(() => expect(message()).toBeDefined());
    const code = sections(message()!.blocks).filter((text) => text.startsWith("```"));
    expect(code.length).toBeGreaterThan(1);
    for (const text of code) expect(text.length).toBeLessThanOrEqual(3000);
    expect(code.map(unfenced).join("")).toBe(JSON.stringify(args, null, 2));
  });

  it("post what the tool answered in the Task's thread once the gateway made the call", async () => {
    const { ports, foreman, slack, taskId, item } = await setup();
    await ports.assistant.proposeAction(taskId, "a1", ACTION);
    const itemId = item().id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "slack" });
    await vi.waitFor(() => expect(ports.assistant.mcpCalls).toHaveLength(1));

    await ports.assistant.settleMcpCall(itemId, { performed: true, detail: "Created the note Plan." });

    await vi.waitFor(() =>
      expect(slack.messages()).toContainEqual(
        expect.objectContaining({ channel: THREAD.channel, threadTs: THREAD.threadTs, text: "*Assistant:* Done: Call create_note on notes. Created the note Plan." }),
      ),
    );
  });
});
