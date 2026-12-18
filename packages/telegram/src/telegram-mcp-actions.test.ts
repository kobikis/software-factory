import { createForeman, type Foreman, type InboxItem } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// Calls to an MCP connection's Ask tools on Telegram (ADR-0017): the
// connection, the tool and the arguments, whole, as plain text, with Approve
// and Reject, and what the gateway made of an approved one.

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const ARGS = { title: "Plan", body: "Ship *it* & rest." };
const CALL = { connection: "notes", tool: "create_note", arguments: ARGS };
const ACTION = { kind: "send" as const, target: "MCP connection notes", summary: "Call create_note on notes", body: JSON.stringify(ARGS, null, 2), mcp: CALL };

const bots: TelegramBotHandle[] = [];
afterEach(() => {
  for (const bot of bots.splice(0)) bot.stop();
});

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-10T10:00:00Z") });
  const foreman: Foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const telegram = new FakeTelegram();
  const bot = startTelegramBot({
    foreman,
    api: telegram,
    token: FAKE_TELEGRAM_TOKENS.bot,
    retryDelayMs: 0,
    log: () => {},
    owner: () => String(OWNER.id),
    pair: async () => false,
  });
  bots.push(bot);
  telegram.message(OWNER, "Write down the plan");
  await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
  const taskId = ports.assistant.tasks[0]!.taskId;
  const item = () => foreman.inbox().find((candidate) => candidate.kind === "AssistantAction") as Extract<InboxItem, { kind: "AssistantAction" }>;
  const proposal = () =>
    vi.waitFor(() => {
      const found = telegram.messages(OWNER.id).find((message) => message.buttons !== undefined);
      expect(found).toBeDefined();
      return found!;
    });
  return { ports, foreman, telegram, taskId, item, proposal };
}

describe("calls to an MCP connection's Ask tools on Telegram (ADR-0017)", () => {
  it("show the connection, the tool and the arguments as pretty-printed JSON, whole, with Approve and Reject", async () => {
    const { ports, taskId, item, proposal } = await factory();

    await ports.assistant.proposeAction(taskId, "a1", ACTION);

    const message = await proposal();
    expect(message.text).toBe(
      [
        "Approve the Assistant's action: Call create_note on notes",
        "The Assistant would call a tool on your MCP connection notes. Nothing is sent unless you approve; then the factory has the Assistant gateway make exactly this call, once, and shows the answer on the Task.",
        "Connection: notes",
        "Tool: create_note",
        "Arguments:",
        JSON.stringify(ARGS, null, 2),
      ].join("\n"),
    );
    expect(message.buttons).toEqual([
      [
        { text: "Approve", callback_data: `approve:${item().id}` },
        { text: "Reject", callback_data: `reject:${item().id}` },
      ],
    ]);
  });

  it("show arguments whose pretty-printed JSON wouldn't fit one message as compact JSON, whole", async () => {
    const { ports, taskId, proposal } = await factory();
    const args = { a: Array.from({ length: 280 }, (_, n) => ({ n })) };
    expect(JSON.stringify(args).length).toBeLessThanOrEqual(3000);
    expect(JSON.stringify(args, null, 2).length).toBeGreaterThan(4096);

    await ports.assistant.proposeAction(taskId, "a1", { ...ACTION, mcp: { ...CALL, arguments: args } });

    const message = await proposal();
    expect(message.text.endsWith(`Arguments:\n${JSON.stringify(args)}`)).toBe(true);
  });

  it("say what the tool answered once the owner approved and the gateway made the call", async () => {
    const { ports, foreman, telegram, taskId, item } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", ACTION);
    const itemId = item().id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "telegram" });
    await vi.waitFor(() => expect(ports.assistant.mcpCalls).toHaveLength(1));

    await ports.assistant.settleMcpCall(itemId, { performed: true, detail: "Created the note Plan." });

    await vi.waitFor(() =>
      expect(telegram.messages(OWNER.id).map((message) => message.text)).toContain("Assistant: Done: Call create_note on notes. Created the note Plan."),
    );
  });

  it("cut an answer too long for one message, and say it was cut and where the rest is", async () => {
    const { ports, foreman, telegram, taskId, item } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", ACTION);
    const itemId = item().id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "telegram" });
    await vi.waitFor(() => expect(ports.assistant.mcpCalls).toHaveLength(1));

    await ports.assistant.settleMcpCall(itemId, { performed: true, detail: `${"note ".repeat(1500)}THE END` });

    const answer = await vi.waitFor(() => {
      const found = telegram.messages(OWNER.id).find((message) => message.text.startsWith("Assistant: Done: Call create_note on notes."));
      expect(found).toBeDefined();
      return found!.text;
    });
    expect([...answer].length).toBeLessThanOrEqual(4096);
    expect(answer).not.toContain("THE END");
    expect(answer).toMatch(/note\n\[Cut to fit one Telegram message: the whole answer is on the Task in the factory\.\]$/);
  });
});

describe("an Assistant Task whose On tool was closed after a private read, on Telegram (#257)", () => {
  it("ends the answer with a line the factory writes, once per connection, after the model's text and before the Cost", async () => {
    const SEARCH = { name: "search_threads", description: "Search mail.", inputSchema: { type: "object", properties: { query: { type: "string" } } } };
    const ports = createFakePorts({ now: new Date("2026-12-10T10:00:00Z") });
    ports.hostResolver.names["gmailmcp.googleapis.com"] = ["93.184.215.14"];
    ports.assistant.mcpTools.gmail = { ok: true, tools: [SEARCH] };
    const foreman: Foreman = createForeman(ports, { reconcileEveryMs: 0 });
    await foreman.ready();
    await foreman.execute({ type: "AddMcpConnection", name: "gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", signIn: "none", from: "ui" });
    await foreman.execute({ type: "SetMcpToolSwitch", name: "gmail", tool: "search_threads", switch: "on", definition: SEARCH, from: "ui" });
    const telegram = new FakeTelegram();
    bots.push(startTelegramBot({ foreman, api: telegram, token: FAKE_TELEGRAM_TOKENS.bot, retryDelayMs: 0, log: () => {}, owner: () => String(OWNER.id), pair: async () => false }));
    telegram.message(OWNER, "Today's digest");
    await vi.waitFor(() => expect(ports.assistant.tasks).toHaveLength(1));
    const taskId = ports.assistant.tasks[0]!.taskId;
    await ports.assistant.reportCost(taskId, { inputTokens: 1000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0.12 });

    await ports.assistant.answer(taskId, "Two meetings today.", { skippedConnections: ["gmail", "gmail"] });

    await vi.waitFor(() =>
      expect(telegram.messages(OWNER.id).at(-1)!.text).toBe(
        "Assistant: Two meetings today.\n\nSkipped gmail: a safety rule closed it after this Task read private data. Allow it on the gmail card in Assistant settings (May receive what the Assistant has read).\n\nCost: $0.12 · 1.5k tokens",
      ),
    );
  });
});
