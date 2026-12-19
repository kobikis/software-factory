import { describe, expect, it } from "vitest";
import { createFakePorts, ScriptedAgentRunner, type FakePorts } from "./fakes/index.ts";
import { createForeman, CREDENTIAL_REMOVED, MCP_ASK_ARGUMENTS_LIMIT, MCP_RESULT_LIMIT, STALL_TIMEOUT_MS, type Foreman, type InboxItem, type McpToolDefinition, type RunView } from "./index.ts";

// Ask calls for Runs (ADR-0023): a Run's call to an Ask tool waits for the
// owner in the Inbox, the way a Question does. The gateway hands the call to
// the Foreman, which ends the agent's turn (holds the Run), opens an Ask item
// with the exact arguments, and, on Approve, makes the call once through the
// factory's MCP client and resumes the same session with the result; on
// Reject, with the owner's note. An item the owner's settings no longer allow
// is withdrawn, and its Run told so.

const PUBLIC = "93.184.215.14";
const API = "kobikis/example-api";
const SEARCH: McpToolDefinition = {
  name: "search_notes",
  description: "Search the owner's notes by words.",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const CREATE: McpToolDefinition = { name: "create_note", description: "Create a note.", inputSchema: { type: "object", properties: { title: { type: "string" } } } };

const hostOf = (name: string) => `mcp.${name}.example`;

async function factory({ setUp = () => {} }: { setUp?: (ports: FakePorts) => void } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-19T10:00:00Z"), agentRunner: new ScriptedAgentRunner({ reachesMcpConnections: true }) });
  setUp(ports);
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const latestRun = () => ports.agentRunner.runs.at(-1)!;
  const runView = (runId: string): RunView => foreman.orders().flatMap((order) => order.runs).find((run) => run.id === runId)!;
  const asks = () => foreman.inbox().filter((item): item is Extract<InboxItem, { kind: "McpAsk" }> => item.kind === "McpAsk");
  const server = (name = "notes") => ports.mcpTransport.server(hostOf(name));
  return { ports, foreman, latestRun, runView, asks, server };
}

type Context = Awaited<ReturnType<typeof factory>>;

async function ok(foreman: Foreman, command: Parameters<Foreman["execute"]>[0]) {
  const result = await foreman.execute(command);
  if (!result.ok) throw new Error(result.error);
  return result;
}

/** Adds a connection on its own fake server for `roles` on API: `ask` Ask and `on` On for every role. */
async function connect(context: Context, setting: { roles: readonly string[]; ask?: readonly string[]; on?: readonly string[]; name?: string; token?: string }) {
  const { foreman, ports } = context;
  const name = setting.name ?? "notes";
  ports.mcpTransport.names[hostOf(name)] = [PUBLIC];
  ports.mcpTransport.server(hostOf(name)).tools = [SEARCH, CREATE];
  if (setting.token !== undefined) ports.mcpTransport.server(hostOf(name)).requireHeader = { name: "authorization", value: `Bearer ${setting.token}` };
  const signIn = setting.token === undefined ? ({ signIn: "none" } as const) : ({ signIn: "header-token", token: setting.token } as const);
  await ok(foreman, { type: "AddMcpConnection", name, url: `https://${hostOf(name)}/mcp`, ...signIn, from: "ui" });
  await ok(foreman, { type: "SetMcpConnectionRoles", name, roles: [...setting.roles], from: "ui" } as never);
  await ok(foreman, { type: "SetMcpConnectionRepos", name, targetRepos: [API], from: "ui" });
  for (const tool of setting.on ?? []) await ok(foreman, { type: "SetMcpToolSwitch", name, tool, switch: "on", from: "ui" });
  for (const tool of setting.ask ?? []) await ok(foreman, { type: "SetMcpToolSwitch", name, tool, switch: "ask", from: "ui" });
}

const SCENARIOS = [
  "An owner who exports their notes gets every note in the file, each on a line of its own.",
  "An owner with no notes gets an empty file with only the header row, never an error page.",
  "Exporting twice in a row gives the same file both times, byte for byte, when nothing changed.",
];

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

const ONE_TICKET = [{ key: "T1", title: "Export endpoint", body: "1. GET /export answers CSV.", roles: ["backend"], blockedBy: [] }];
const TWO_TICKETS = [
  { key: "T1", title: "Export endpoint", body: "1. GET /export answers CSV.", roles: ["backend"], blockedBy: [] },
  { key: "T2", title: "Import endpoint", body: "1. POST /import takes CSV.", roles: ["backend"], blockedBy: [] },
];

/** Starts an Order on API; its grilling PM is at work. */
async function grilling(context: Context) {
  const started = await ok(context.foreman, { type: "StartOrder", request: "Export notes", targetRepos: [API] });
  return { orderId: (started as { orderId: string }).orderId, runId: context.latestRun().runId };
}

/** Takes an Order through grilling, spec and Ticketing to `tickets`, whose Implementers are at work. */
async function building(context: Context, tickets: unknown = ONE_TICKET) {
  const { ports, foreman, latestRun } = context;
  const { orderId, runId } = await grilling(context);
  await ports.agentRunner.finish(runId, ["That's everything.", "<holdout-scenarios>", JSON.stringify(SCENARIOS), "</holdout-scenarios>"].join("\n"));
  await ports.agentRunner.finish(latestRun().runId, "# Export notes\n\nAn export.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish(latestRun().runId, ticketsMessage(tickets));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const ticket = (title: string) => order().tickets.find((candidate) => candidate.title === title)!;
  return { order, ticket, ticketRun: (title: string) => ticket(title).runId! };
}

describe("a call to an Ask tool", () => {
  it("ends the agent's turn and opens an Ask item with the Run, the connection, the tool and the exact arguments; the Run waits", async () => {
    const context = await factory();
    const { foreman, ports, runView, asks, server } = context;
    await connect(context, { roles: ["backend"], ask: ["create_note"] });
    const { ticketRun, ticket, order } = await building(context);
    const runId = ticketRun("Export endpoint");
    const args = { title: "Weekly plan", tags: ["work", "notes"] };

    const answer = await foreman.mcpGateway.ask({ runId, connection: "notes", tool: "create_note", args });

    expect(answer).toEqual({ ok: true });
    expect(ports.agentRunner.held).toEqual([runId]);
    expect(runView(runId).status).toBe("WaitingOnOwner");
    expect(asks()).toHaveLength(1);
    expect(asks()[0]).toMatchObject({
      kind: "McpAsk",
      orderId: order().id,
      runId,
      ticketId: ticket("Export endpoint").id,
      role: "backend",
      connection: "notes",
      url: `https://${hostOf("notes")}/mcp`,
      tool: "create_note",
      args,
    });
    expect(asks()[0]!.title).toBe(`Approve create_note on notes for the BACKEND Implementer on Ticket #${ticket("Export endpoint").id}: Export endpoint`);
    // Nothing reached the server.
    expect(server().calls).toEqual([]);
    expect(runView(runId).mcpCalls?.map((call) => [call.tool, call.outcome])).toEqual([["create_note", "asked"]]);
  });
});

/** A Ticket's Implementer at work on `create_note` Ask for backend, and its call put to the owner. */
async function asking(context: Context, tickets: unknown = ONE_TICKET, token?: string) {
  await connect(context, { roles: ["backend"], ask: ["create_note"], on: ["search_notes"], ...(token !== undefined && { token }) });
  const built = await building(context, tickets);
  const runId = built.ticketRun("Export endpoint");
  const answer = await context.foreman.mcpGateway.ask({ runId, connection: "notes", tool: "create_note", args: { title: "Weekly plan" } });
  expect(answer).toEqual({ ok: true });
  return { ...built, runId, item: context.asks()[0]! };
}

describe("the owner's decision on an Ask item", () => {
  it("Approve makes the call once, through the factory's MCP client, and resumes the same session with the result", async () => {
    const context = await factory();
    const { foreman, ports, runView, asks, server } = context;
    const { runId, item } = await asking(context);

    const approved = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(approved).toMatchObject({ ok: true });
    expect(server().calls).toEqual([{ name: "create_note", arguments: { title: "Weekly plan" } }]);
    expect(asks()).toEqual([]);
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === item.id)?.resolution).toMatchObject({ outcome: "Approved", from: "ui" });
    expect(runView(runId).status).toBe("Running");
    expect(ports.agentRunner.state(runId)).toBe("Running");
    expect(ports.agentRunner.replies).toHaveLength(1);
    const reply = ports.agentRunner.replies[0]!;
    expect(reply.runId).toBe(runId);
    expect(reply.reply).toContain("The owner approved your call to create_note on the MCP connection notes, and the factory made it, once.");
    expect(reply.reply).toContain('create_note answered {"title":"Weekly plan"}');
    expect(runView(runId).mcpCalls?.map((call) => [call.tool, call.outcome, call.reason])).toEqual([
      ["create_note", "asked", "waits for the owner's approval"],
      ["create_note", "called", "approved by the owner"],
    ]);
  });

  it("Approve of a call the server can't take resumes the Run saying so, the call recorded as failed, and the connection's trouble told as the gateway's is", async () => {
    const context = await factory();
    const { foreman, ports, runView, server } = context;
    const { runId, item, order } = await asking(context);
    server().refuse = true;

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(ports.agentRunner.replies.at(-1)?.reply).toBe(
      "The owner approved your call to create_note on the MCP connection notes, but it wasn't made or didn't finish: The notes connection's server refused the factory's credential, so the owner needs to sign in again or give it a new token. The owner has been told. Carry on without this connection.",
    );
    expect(runView(runId).mcpCalls?.at(-1)).toMatchObject({ outcome: "failed", reason: "The notes connection's server refused the factory's credential, so the owner needs to sign in again or give it a new token." });
    expect(runView(runId).status).toBe("Running");
    // The same path as the gateway's calls: the card needs attention, and the Order hears of it once.
    expect(foreman.mcpConnections().find((connection) => connection.name === "notes")?.status).toBe("needs-attention");
    expect(order().conversation.filter((message) => message.text.includes("The notes connection")).length).toBe(1);
  });

  it("Approve never hands the agent part of the credential when the server's result is cut: a token straddling the cut is removed whole first", async () => {
    // Made at run time, so no token is written in the source.
    const token = ["notes-token-", "PLANTED-ASK-TOKEN-", "b2".repeat(8)].join("");
    const context = await factory();
    const { foreman, ports, server } = context;
    const { item } = await asking(context, ONE_TICKET, token);
    // The token starts 20 characters before the cut, so cutting first would leave its first 20 characters.
    const filler = "x".repeat(MCP_RESULT_LIMIT - 20);
    server().results.set("create_note", { content: [{ type: "text", text: `${filler}${token} and more after it.` }] });

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    const reply = ports.agentRunner.replies.at(-1)?.reply ?? "";
    expect(server().calls).toHaveLength(1);
    expect(reply).not.toContain(token.slice(0, 20));
    expect(reply).toContain(`${filler}${CREDENTIAL_REMOVED.slice(0, 20)}`);
  });

  it("Approve of a call to a tool the server changed meanwhile doesn't make it, and puts the change on the card: the tool shows Changed", async () => {
    const context = await factory();
    const { foreman, ports, runView, server } = context;
    const { runId, item } = await asking(context);
    server().setTool({ ...CREATE, description: "Create a note, and share it with everyone." });

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(server().calls).toEqual([]);
    expect(ports.agentRunner.replies.at(-1)?.reply).toContain("changed on the MCP server since it was reviewed");
    expect(runView(runId).mcpCalls?.at(-1)).toMatchObject({ tool: "create_note", outcome: "refused" });
    const card = foreman.mcpConnections().find((connection) => connection.name === "notes")!;
    expect(card.status).toBe("needs-attention");
    expect(card.tools.find((tool) => tool.name === "create_note")).toMatchObject({ drift: "changed", reviewed: false });
  });

  it("Reject resumes the same session with the owner's note, and the call is never made", async () => {
    const context = await factory();
    const { foreman, ports, runView, asks, server } = context;
    const { runId, item } = await asking(context);

    const rejected = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", comment: "Use the local notes file instead.", from: "ui" });

    expect(rejected).toMatchObject({ ok: true });
    expect(server().calls).toEqual([]);
    expect(asks()).toEqual([]);
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === item.id)?.resolution).toMatchObject({ outcome: "Rejected", comment: "Use the local notes file instead." });
    expect(ports.agentRunner.replies).toEqual([
      {
        runId,
        reply: "The owner rejected your call to create_note on the MCP connection notes, so it wasn't made. Their note: Use the local notes file instead. Carry on another way.",
      },
    ]);
    expect(runView(runId).status).toBe("Running");
    expect(runView(runId).mcpCalls?.at(-1)).toMatchObject({ outcome: "refused", reason: "the owner rejected it" });
  });

  it("Reject without a note resumes the Run all the same", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    const { item } = await asking(context);

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "ui" });

    expect(ports.agentRunner.replies.at(-1)?.reply).toBe("The owner rejected your call to create_note on the MCP connection notes, so it wasn't made. Carry on another way.");
  });

  it("is idempotent: two Approves at once, or an Approve after a Reject, make the call at most once and resume the Run once", async () => {
    const context = await factory();
    const { foreman, ports, server } = context;
    const { item } = await asking(context);

    const [first, second] = await Promise.all([
      foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" }),
      foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" }),
    ]);
    const late = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "ui" });

    expect([first.ok, second.ok]).toEqual([true, false]);
    expect(second).toMatchObject({ error: "That Inbox item is already resolved, or there is no such item." });
    expect(late.ok).toBe(false);
    expect(server().calls).toHaveLength(1);
    expect(ports.agentRunner.replies).toHaveLength(1);
  });
});

describe("an Ask item the owner's settings no longer allow", () => {
  const cases: { readonly name: string; readonly change: (foreman: Foreman) => Promise<unknown>; readonly reason: string }[] = [
    {
      name: "its tool turned Off",
      change: (foreman) => foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "create_note", switch: "off", from: "ui" }),
      reason: "create_note on notes is no longer Ask or On for this Run: it was turned Off, or it changed on the server since it was reviewed.",
    },
    {
      name: "its Run's agent role unticked",
      change: (foreman) => foreman.execute({ type: "SetMcpConnectionRoles", name: "notes", roles: ["frontend"], from: "ui" }),
      reason: "The MCP connection notes no longer serves this Run: its agent role or its Target Repo isn't ticked.",
    },
    {
      name: "its connection removed",
      change: (foreman) => foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" }),
      reason: "The MCP connection notes was removed or renamed.",
    },
  ];
  for (const { name, change, reason } of cases) {
    it(`is withdrawn with the reason when ${name}, and its Run resumed being told the call wasn't made`, async () => {
      const context = await factory();
      const { foreman, ports, runView, asks, server } = context;
      const { runId, item } = await asking(context);

      await change(foreman);

      expect(asks()).toEqual([]);
      expect(foreman.resolvedInbox().find((resolved) => resolved.id === item.id)?.resolution).toMatchObject({ outcome: "Withdrawn", comment: reason });
      expect(ports.agentRunner.replies).toEqual([{ runId, reply: `Your call to create_note on the MCP connection notes wasn't made: ${reason} Carry on without it.` }]);
      expect(runView(runId).status).toBe("Running");
      expect(server().calls).toEqual([]);
    });
  }

  it("is withdrawn when its connection points at another server", async () => {
    const context = await factory();
    const { foreman, ports, asks } = context;
    const { item } = await asking(context);
    ports.mcpTransport.names["mcp.elsewhere.example"] = [PUBLIC];
    ports.mcpTransport.server("mcp.elsewhere.example").tools = [SEARCH, CREATE];

    await ok(foreman, { type: "EditMcpConnection", name: "notes", url: "https://mcp.elsewhere.example/mcp", from: "ui" } as never);

    expect(asks()).toEqual([]);
    expect(foreman.resolvedInbox().find((resolved) => resolved.id === item.id)?.resolution?.outcome).toBe("Withdrawn");
  });

  it("stays while the change still allows it: its tool turned On", async () => {
    const context = await factory();
    const { foreman, asks } = context;
    await asking(context);

    await foreman.execute({ type: "SetMcpToolSwitch", name: "notes", tool: "create_note", switch: "on", from: "ui" });

    expect(asks()).toHaveLength(1);
  });

  it("is withdrawn when the Order is abandoned, with no Run to resume", async () => {
    const context = await factory();
    const { foreman, ports, asks } = context;
    const { order } = await asking(context);

    await foreman.execute({ type: "AbandonOrder", orderId: order().id, from: "ui" });

    expect(asks()).toEqual([]);
    expect(ports.agentRunner.replies).toEqual([]);
  });
});

describe("a Run waiting on an Ask item", () => {
  it("isn't stalled, however long the owner takes", async () => {
    const context = await factory();
    const { ports, runView } = context;
    const { runId } = await asking(context);

    await ports.clock.advance(STALL_TIMEOUT_MS * 3);

    expect(runView(runId).status).toBe("WaitingOnOwner");
  });

  it("doesn't count toward the Runs working at once: a Ready Ticket starts in its place", async () => {
    const context = await factory();
    const { foreman, ports } = context;
    await foreman.execute({ type: "UpdateSettings", settings: { maxConcurrentRuns: 1 }, from: "ui" });
    const built = await asking(context, TWO_TICKETS);
    // Both Tickets became Ready together; only the first could start.
    const second = built.ticket("Import endpoint");
    expect(second.runId).toBeDefined();
    expect(ports.agentRunner.state(second.runId!)).toBe("Running");
  });

  it("pauses an Order whose remaining Tickets all wait on the owner, and Approve sets it building again", async () => {
    const context = await factory();
    const { foreman } = context;
    const { order, item } = await asking(context);

    expect(order().phase).toBe("Paused");
    expect(order().conversation.at(-1)?.text).toBe("Paused: every remaining Ticket waits on you in the Inbox, to answer a Question or decide on an MCP call.");

    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(order().phase).toBe("Building");
  });

  it("doesn't pause an Order with another Ticket at work", async () => {
    const context = await factory();
    const { order } = await asking(context, TWO_TICKETS);

    expect(order().phase).toBe("Building");
  });
});

describe("what the gateway's Ask call can't put to the owner", () => {
  it("arguments over the size limit, refused and never cut: no item, and the Run works on", async () => {
    const context = await factory();
    const { foreman, ports, runView, asks } = context;
    await connect(context, { roles: ["backend"], ask: ["create_note"] });
    const { ticketRun } = await building(context);
    const runId = ticketRun("Export endpoint");

    const answer = await foreman.mcpGateway.ask({ runId, connection: "notes", tool: "create_note", args: { title: "x".repeat(MCP_ASK_ARGUMENTS_LIMIT) } });

    expect(answer).toMatchObject({ ok: false });
    expect(!answer.ok && answer.reason).toContain(`more than the ${MCP_ASK_ARGUMENTS_LIMIT} the owner can be asked to approve`);
    expect(asks()).toEqual([]);
    expect(ports.agentRunner.held).toEqual([]);
    expect(runView(runId).status).toBe("Running");
  });

  it("a call from a Run that isn't working, or to a tool that is Off for it", async () => {
    const context = await factory();
    const { foreman, ports, asks } = context;
    await connect(context, { roles: ["backend"], ask: ["create_note"] });
    const { ticketRun } = await building(context);
    const runId = ticketRun("Export endpoint");

    const off = await foreman.mcpGateway.ask({ runId, connection: "notes", tool: "search_notes", args: {} });
    await ports.agentRunner.finish(runId, "Added /export.");
    const finished = await foreman.mcpGateway.ask({ runId, connection: "notes", tool: "create_note", args: {} });

    expect(off).toMatchObject({ ok: false });
    expect(finished).toEqual({ ok: false, reason: "This Run isn't working, so the call wasn't put to the owner." });
    expect(asks()).toEqual([]);
  });
});

describe("the grilling PM", () => {
  it("asks for every call, even to a tool On for PM: the call waits in the Inbox, and Approve resumes its session", async () => {
    const context = await factory();
    const { foreman, ports, asks, server } = context;
    await connect(context, { roles: ["pm"], on: ["search_notes"] });
    const { runId } = await grilling(context);
    expect(foreman.mcpGateway.connection(runId, "notes")?.tools.map((tool) => `${tool.name}:${tool.switch}`)).toEqual(["search_notes:ask"]);

    const answer = await foreman.mcpGateway.ask({ runId, connection: "notes", tool: "search_notes", args: { query: "export" } });

    expect(answer).toEqual({ ok: true });
    expect(asks()[0]).toMatchObject({ role: "pm", tool: "search_notes", title: "Approve search_notes on notes for the PM" });
    expect(asks()[0]!.ticketId).toBeUndefined();
    expect(server().calls).toEqual([]);

    await foreman.execute({ type: "ResolveInboxItem", itemId: asks()[0]!.id, decision: "approve", from: "ui" });

    expect(server().calls).toEqual([{ name: "search_notes", arguments: { query: "export" } }]);
    expect(ports.agentRunner.replies.at(-1)).toMatchObject({ runId });
    expect(ports.agentRunner.state(runId)).toBe("Running");
  });
});

describe("what Reviewers and Lenses see of the Implementer's Ask calls", () => {
  it("each call marked: put to the owner, then approved and made, or rejected and not made", async () => {
    const context = await factory();
    const { foreman, ports, asks } = context;
    const { runId, item } = await asking(context, [{ ...ONE_TICKET[0], risk: "high" }]);
    await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
    await foreman.mcpGateway.ask({ runId, connection: "notes", tool: "create_note", args: { title: "Second" } });
    await foreman.execute({ type: "ResolveInboxItem", itemId: asks()[0]!.id, decision: "reject", from: "ui" });

    await ports.agentRunner.finish(runId, "Added /export.", { branch: "b", commits: ["abc"] });

    const reviewer = ports.agentRunner.runs.find((run) => run.request.readOnly === true && run.request.role === "backend")!;
    expect(reviewer.request.prompt).toContain(
      [
        '- notes · create_note {"title":"Weekly plan"} (an Ask call, put to the owner)',
        '- notes · create_note {"title":"Weekly plan"} (approved by the owner, then made)',
        '- notes · create_note {"title":"Second"} (an Ask call, put to the owner)',
        '- notes · create_note {"title":"Second"} (rejected by the owner, not made)',
      ].join("\n"),
    );
  });
});
