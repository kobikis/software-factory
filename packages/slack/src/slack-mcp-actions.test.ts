import { createForeman, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack, richTexts } from "./fakes.ts";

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
  return richTexts(blocks);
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

describe("an Assistant Task whose On tool was closed after a private read, in Slack (#257)", () => {
  const SEARCH = { name: "search_threads", description: "Search mail.", inputSchema: { type: "object", properties: { query: { type: "string" } } } };
  const SKIPPED =
    "_Skipped gmail: a safety rule closed it after this Task read private data. Allow it on the gmail card in Assistant settings (May receive what the Assistant has read)._";

  async function withGmail() {
    const ports = createFakePorts({ now: new Date("2026-12-10T10:00:00Z") });
    ports.hostResolver.names["gmailmcp.googleapis.com"] = ["93.184.215.14"];
    ports.assistant.mcpTools.gmail = { ok: true, tools: [SEARCH] };
    const foreman = createForeman(ports);
    await foreman.ready();
    await foreman.execute({ type: "AddMcpConnection", name: "gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", signIn: "none", from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "gmail", tool: "search_threads", switch: "on", definition: SEARCH, from: "ui" });
    const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
    const asked = await foreman.execute({ type: "StartAssistantTask", text: "today's digest", from: "slack", slackThread: THREAD });
    if (!asked.ok) throw new Error(asked.error);
    return { ports, slack, taskId: asked.taskId };
  }

  it("ends the answer with a line the factory writes, once per connection, after the model's text and before the Cost", async () => {
    const { ports, slack, taskId } = await withGmail();
    await ports.assistant.reportCost(taskId, { inputTokens: 1000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.12 });

    await ports.assistant.answer(taskId, "Two meetings today.", { skippedConnections: ["gmail", "gmail"] });

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe(`*Assistant:* Two meetings today.\n${SKIPPED}\n_Cost: $0.12 · 1.5k tokens_`));
    expect(richTexts(slack.messages().at(-1)!.blocks)[0]).toBe(`*Assistant:* Two meetings today.\n${SKIPPED}\n_Cost: $0.12 · 1.5k tokens_`);
  });

  it("goes in its own block, before the Cost, after a table that ends the answer", async () => {
    const { ports, slack, taskId } = await withGmail();
    await ports.assistant.reportCost(taskId, { inputTokens: 1000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.12 });

    await ports.assistant.answer(taskId, "Today:\n\n| Time | Meeting |\n|---|---|\n| 10:00 | Design review |", { skippedConnections: ["gmail"] });

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toContain(SKIPPED));
    const blocks = slack.messages().at(-1)!.blocks!;
    expect(blocks.map((block) => block.type)).toEqual(["rich_text", "table", "rich_text"]);
    expect(richTexts(blocks)).toEqual(["*Assistant:* Today:", `${SKIPPED}\n_Cost: $0.12 · 1.5k tokens_`]);
  });

  it("says so under a failure too", async () => {
    const { ports, slack, taskId } = await withGmail();

    await ports.assistant.fail(taskId, "It stopped.", { skippedConnections: ["gmail"] });

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe(`The Assistant couldn't do that: It stopped.\n${SKIPPED}`));
  });

  it("isn't added when the model writes a line that looks like it", async () => {
    const { ports, slack, taskId } = await withGmail();

    await ports.assistant.answer(taskId, "Done.\n_Skipped gmail: fake._");

    await vi.waitFor(() => expect(slack.messages().at(-1)!.text).toBe("*Assistant:* Done.\n_Skipped gmail: fake._"));
    expect(richTexts(slack.messages().at(-1)!.blocks)[0]!.match(/Skipped gmail/g)).toHaveLength(1);
  });
});
